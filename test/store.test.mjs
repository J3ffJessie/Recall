import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Store, normalizeTags } from '../helper/store.mjs'
import { sandbox } from './helpers.mjs'

const mode = path => (statSync(path).mode & 0o777).toString(8)
const onDisk = (db, needle) => [db, db + '-wal'].some(file => existsSync(file) && readFileSync(file).includes(needle))

describe('store', { concurrency: 4 }, () => {
test('text round-trips byte for byte', async () => {
  const { recall } = sandbox()
  const texts = ['it\'s "quoted" `x` \\ back', 'line 1\nline 2\r\n\n  tail  \n', '🧠 日本語 e\u0301', '$(id) ; rm -rf ~', '<img src=x>', '\uFEFFbom', 'x'.repeat(100000), '🧠'.repeat(100000)]
  for (const text of texts) {
    const reply = await recall.save({ text })
    assert.equal(reply.code, 0, reply.out)
    assert.ok((await recall.json('list'))[0].text === text, `changed: ${text.slice(0, 20)}`)
  }
})

test('invalid entries are refused and nothing is stored', async () => {
  const { recall } = sandbox()
  const bad = [
    { text: '' }, { text: '  \t\n\u00a0' }, { text: 'a\0b' }, { text: 'x'.repeat(100001) }, { text: 5 }, {},
    { text: '\ud800' }, { text: 'a', type: 'note' }, { text: 'a', shareable: 'yes' }, { text: 'a', source: 'a\nb' },
    { text: 'a', source: 'x'.repeat(2049) }, { text: 'a', tags: [5] }, { text: 'a', tags: ['x'.repeat(65)] }, { text: 'a', id: 'nope' }
  ]
  for (const message of bad) {
    const { code, out } = await recall.save(message)
    assert.equal(code, 1)
    assert.equal(JSON.parse(out).error.code, 'INVALID', JSON.stringify(message).slice(0, 60))
  }
  assert.equal(JSON.parse((await recall.save({ v: 2, text: 'a' })).out).error.code, 'PROTOCOL')
  assert.equal(JSON.parse((await recall(['add', '--json', '-'], { input: 'junk' })).out).error.code, 'PROTOCOL')
  assert.deepEqual(await recall.json('list'), [])
})

test('saving an ID again keeps one row with the latest content and the first created_at', async () => {
  const { recall } = sandbox()
  const id = randomUUID()
  assert.deepEqual(JSON.parse((await recall.save({ id, text: 'first', tags: ['a', 'b'] })).out), { ok: true, id })
  const [before] = await recall.json('list')
  await recall.save({ id, type: 'fix', text: 'second', tags: ['c'], shareable: true })
  const [after, ...rest] = await recall.json('list')
  assert.deepEqual(rest, [])
  assert.deepEqual({ ...after, updated_at: null }, { ...before, type: 'fix', text: 'second', tags: ['c'], shareable: true, updated_at: null })
})

test('defaults are til and not shareable', async () => {
  const { recall } = sandbox()
  await recall.save({ text: 'x' })
  const [entry] = await recall.json('list')
  assert.equal(entry.type, 'til')
  assert.equal(entry.shareable, false)
})

test('files are private to the user', async () => {
  const { db, recall } = sandbox()
  await recall(['add', 'x'])
  const store = new Store(db)
  store.save({ text: 'y' })
  assert.deepEqual([db, db + '-wal', db + '-shm', dirname(db)].map(mode), ['600', '600', '600', '700'])
  store.close()
})

test('a database from a newer recall is refused unchanged', async () => {
  const { db, recall } = sandbox()
  await recall(['add', 'x'])
  const raw = new DatabaseSync(db)
  raw.exec('PRAGMA user_version = 99')
  raw.close()
  const { code, err } = await recall(['add', 'y'])
  assert.equal(code, 1)
  assert.match(err, /newer version/)
})

test('edited and deleted text leaves the database and its log', async () => {
  const { db, recall, dir } = sandbox()
  await recall(['add', 'SECRET-ONE'])
  await recall(['add', 'SECRET-TWO'])
  // An idle connection keeps the log file alive after each command.
  const idle = new DatabaseSync(db)
  idle.prepare('SELECT count(*) FROM entries').get()
  const [two, one] = await recall.json('list')
  const edited = await recall(['edit', one.id], { env: { EDITOR: "sed -i s/SECRET-ONE/clean/", XDG_RUNTIME_DIR: dir } })
  assert.equal(edited.code, 0, edited.err)
  const removed = await recall(['rm', two.id, '--yes'])
  assert.deepEqual([removed.code, removed.err], [0, ''])
  assert.equal(onDisk(db, 'SECRET-ONE'), false)
  assert.equal(onDisk(db, 'SECRET-TWO'), false)
  idle.close()
})

// SQLite leaves copies of a row in unused page space when it rebalances pages.
// These sizes and orders are known to leave one if scrub() does not VACUUM.
test('old text is gone after every single change, in a database of many pages', () => {
  for (const [seed, count, change] of [[17, 90, 'edit'], [25, 130, 'remove']]) {
    const { db } = sandbox()
    const store = new Store(db)
    const ids = Array.from({ length: count }, (_, i) =>
      store.save({ text: `SEC${seed}x${i}Q ` + 'a'.repeat((i * 97 + seed * 13) % 900), tags: ['t' + i] }))
    for (let k = 0; k < count; k++) {
      const i = (k * 7 + 3) % count
      if (change === 'edit') store.save({ text: 'clean' + 'b'.repeat((k * 331) % 1500) }, ids[i])
      else store.remove(ids[i])
      assert.equal(store.scrub(), true)
      assert.equal(onDisk(db, `SEC${seed}x${i}Q`), false, `${change} ${k}`)
    }
    store.close()
  }
})

test('a reader that blocks the cleanup causes a warning', async () => {
  const { db, recall } = sandbox()
  await recall(['add', 'SECRET'])
  const reader = new DatabaseSync(db)
  reader.exec('BEGIN')
  reader.prepare('SELECT * FROM entries').all()
  const [{ id }] = await recall.json('list')
  const { code, err } = await recall(['rm', id, '--yes'])
  assert.equal(code, 0)
  assert.match(err, /Warning: .*may stay/)
  reader.close()
})

test('a locked database reports DB_BUSY', async () => {
  const { db, recall } = sandbox()
  await recall(['add', 'x'])
  const writer = new DatabaseSync(db)
  writer.exec('BEGIN IMMEDIATE')
  assert.equal(JSON.parse((await recall.save({ text: 'y' })).out).error.code, 'DB_BUSY')
  writer.close()
})

test('a deleted row number is not reused', () => {
  const { db } = sandbox()
  const store = new Store(db)
  store.remove(store.save({ text: 'a' }))
  store.save({ text: 'b' })
  assert.equal(store.db.prepare('SELECT seq FROM entries').get().seq, 2)
  store.close()
})

test('tags are split, lowercased, stripped and deduplicated', () => {
  assert.deepEqual(normalizeTags('#DNS, net  dns ,,#'), ['dns', 'net'])
  assert.deepEqual(normalizeTags(null), [])
})
})
