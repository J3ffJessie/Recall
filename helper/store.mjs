// All SQL lives here. The database is the contract with other programs, so
// every rule the schema cannot express is enforced before writing.
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export const TYPES = ['til', 'fix', 'read', 'task']
const MAX_TEXT = 100000
const MAX_SOURCE = 2048
const MAX_TAG = 64
const MIGRATIONS = ['001.sql']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/

export class RecallError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const invalid = message => new RecallError('INVALID', message)

// Accepts "a, b #c" or an array of such strings.
export function normalizeTags(input) {
  const words = [input ?? []].flat().flatMap(value => {
    if (typeof value !== 'string') throw invalid('Tags must be text.')
    return value.split(/[\s,]+/)
  })
  const tags = [...new Set(words.map(word => word.replace(/^#+/, '').toLowerCase()).filter(Boolean))]
  for (const tag of tags) {
    if (tag.length > MAX_TAG || CONTROL.test(tag) || !tag.isWellFormed()) throw invalid(`Invalid tag (at most ${MAX_TAG} characters).`)
  }
  return tags.sort()
}

export function validate({ type = 'til', text, tags, source, shareable = false }) {
  if (!TYPES.includes(type)) throw invalid(`Unknown type. Use one of: ${TYPES.join(', ')}.`)
  if (typeof text !== 'string' || !text.trim()) throw invalid('The text is empty.')
  // SQLite's length() stops at a NUL, so its CHECK cannot catch these.
  if (text.includes('\0') || !text.isWellFormed()) throw invalid('The text contains invalid characters.')
  if (text.length > MAX_TEXT && [...text].length > MAX_TEXT) throw invalid(`The text is longer than ${MAX_TEXT} characters.`)
  if (source != null && typeof source !== 'string') throw invalid('The source must be text.')
  const link = source?.trim() || null
  if (link && (link.length > MAX_SOURCE || CONTROL.test(link) || !link.isWellFormed())) {
    throw invalid(`The source must be one line of at most ${MAX_SOURCE} characters.`)
  }
  if (typeof shareable !== 'boolean') throw invalid('Shareable must be true or false.')
  return { type, text, tags: normalizeTags(tags), source: link, shareable }
}

// Whether two entries say the same, whatever their dates and tag order.
function sameContent(a, b) {
  const content = ({ type, text, tags, source, shareable }) => ({ type, text, tags: [...tags].sort(), source, shareable })
  return isDeepStrictEqual(content(a), content(b))
}

const likePattern = word => '%' + word.replace(/[\\%_]/g, '\\$&') + '%'

export class Store {
  constructor(path) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    // The timeout must be in force before switching to WAL, or parallel first
    // runs fail with "database is locked" and lose writes.
    this.db = new DatabaseSync(path, { timeout: 2000 })
    this.db.exec(`PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;
      PRAGMA secure_delete = ON;
      PRAGMA temp_store = MEMORY;`)
    this.migrate()
  }

  close() {
    this.db.close()
  }

  version() {
    return this.db.prepare('PRAGMA user_version').get().user_version
  }

  // The next migration must first copy the database to a 0600 backup and
  // delete that copy once verified. 001 has nothing to back up.
  migrate() {
    if (this.version() === MIGRATIONS.length) return
    this.transaction(() => {
      const current = this.version()
      if (current > MIGRATIONS.length) {
        throw new RecallError('DB_NEWER', 'This database was made by a newer version of recall. Update recall to use it.')
      }
      for (let i = current; i < MIGRATIONS.length; i++) {
        this.db.exec(readFileSync(new URL(`migrations/${MIGRATIONS[i]}`, import.meta.url), 'utf8'))
        this.db.exec(`PRAGMA user_version = ${i + 1}`)
      }
    })
  }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw error
    }
  }

  // Inserts, or updates when the ID exists, so a retry after an unknown
  // outcome can never leave two rows. With `expected`, a list of
  // entries, it only replaces an entry that has the content of one of them.
  save(entry, id = randomUUID(), expected) {
    if (typeof id !== 'string' || !UUID.test(id)) throw invalid('Invalid entry ID.')
    const { type, text, tags, source, shareable } = validate(entry)
    const now = new Date().toISOString()
    this.transaction(() => {
      // No one else can write between this check and the save. The content is
      // compared, because two changes can share one updated_at.
      if (expected) {
        const [current] = this.entries({ ids: [id] })
        if (!current) throw new RecallError('NOT_FOUND', 'The entry was deleted in the meantime, so nothing was saved.')
        if (!expected.some(entry => sameContent(entry, current))) {
          throw new RecallError('CONFLICT', 'The entry was changed in the meantime, so nothing was saved.')
        }
      }
      const { seq } = this.db.prepare(`
        INSERT INTO entries (id, type, text, source, shareable, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET type = excluded.type, text = excluded.text,
          source = excluded.source, shareable = excluded.shareable, updated_at = excluded.updated_at
        RETURNING seq`).get(id, type, text, source, shareable ? 1 : 0, now, now)
      this.db.prepare('DELETE FROM entry_tags WHERE entry_seq = ?').run(seq)
      const addTag = this.db.prepare('INSERT INTO entry_tags (entry_seq, tag) VALUES (?, ?)')
      for (const tag of tags) addTag.run(seq, tag)
    })
    return id
  }

  has(id) {
    return this.db.prepare('SELECT 1 FROM entries WHERE id = ?').get(id) !== undefined
  }

  // The FROM and WHERE of a query, with the values to bind.
  filter({ ids, type, tag, since, shareable, words = [] }) {
    const where = []
    const values = []
    const add = (sql, ...bound) => { where.push(sql); values.push(...bound) }
    if (ids) add('id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))
    if (type) add('type = ?', type)
    if (tag) add('EXISTS (SELECT 1 FROM entry_tags WHERE entry_seq = seq AND tag = ?)', tag)
    if (since) add('created_at >= ?', since)
    if (shareable) add('shareable = 1')
    for (const word of words) {
      const pattern = likePattern(word)
      add(`(text LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM entry_tags WHERE entry_seq = seq AND tag LIKE ? ESCAPE '\\'))`, pattern, pattern, pattern)
    }
    return { from: 'FROM entries' + (where.length ? ' WHERE ' + where.join(' AND ') : ''), values }
  }

  // Yields entries, newest first. Each is read only when asked for, so the
  // caller decides how many are in memory.
  *entries({ limit = -1, ...options } = {}) {
    const { from, values } = this.filter(options)
    const rows = this.db.prepare(`
      SELECT id, type, text, source, shareable, created_at, updated_at,
        (SELECT json_group_array(tag ORDER BY tag) FROM entry_tags WHERE entry_seq = seq) AS tags
      ${from} ORDER BY created_at DESC, seq DESC LIMIT ?`).iterate(...values, limit)
    for (const row of rows) yield { ...row, tags: JSON.parse(row.tags), shareable: row.shareable === 1 }
  }

  // How many entries match, whatever the limit.
  count(options) {
    const { from, values } = this.filter(options)
    return this.db.prepare(`SELECT count(*) AS n ${from}`).get(...values).n
  }

  // Newest first. Returns { entries, total }, where total ignores the limit.
  query(options = {}) {
    const entries = [...this.entries(options)]
    return { entries, total: (options.limit ?? -1) < 0 ? entries.length : this.count(options) }
  }

  // Finds one entry by its ID or a unique prefix of at least 4 characters.
  find(prefix) {
    const wanted = String(prefix).toLowerCase()
    if (!/^[0-9a-f-]{4,36}$/.test(wanted)) throw invalid('Give an entry ID, or at least its first 4 characters.')
    const ids = this.db.prepare("SELECT id FROM entries WHERE id LIKE ? || '%' ORDER BY id LIMIT 10").all(wanted).map(row => row.id)
    if (!ids.length) throw new RecallError('NOT_FOUND', `No entry starts with ${wanted}.`)
    if (ids.length > 1) throw new RecallError('AMBIGUOUS', `Several entries start with ${wanted}:\n${ids.join('\n')}`)
    return this.query({ ids }).entries[0]
  }

  remove(id) {
    this.db.prepare('DELETE FROM entries WHERE id = ?').run(id)
  }

  // Clears replaced or deleted text from the files. secure_delete alone is not
  // enough: moving rows between pages leaves copies in unused space, which only
  // a rebuild removes. Returns false when another program prevents it.
  scrub() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        this.db.exec('VACUUM')
        if (this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy === 0) return true
      } catch {
        // The change itself is already saved, so a failure here is a warning.
      }
    }
    return false
  }
}
