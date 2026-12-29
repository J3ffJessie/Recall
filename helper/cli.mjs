// The recall command. The overlay runs `recall add --json -`; people use the rest.
import { parseArgs } from 'node:util'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { RecallError, Store, TYPES, normalizeTags } from './store.mjs'
import { day, exportEntries, parseEditFile, toEditFile } from './markdown.mjs'

// Everything recall creates is private to the user.
process.umask(0o077)

const USAGE = `Usage:
  recall add [text|-] [--type T] [--tag a,b] [--source S] [--shareable]
  recall list [filters] [--limit N] [--json [--max-bytes N]]
  recall search <words...> [filters] [--limit N] [--json [--max-bytes N]]
  recall export [id...] [filters] [--out FILE [--force]]
  recall edit <id>
  recall rm <id> [--yes]
  recall voice            filter for dictation tools, see the README

Types:   ${TYPES.join(', ')} (default til)
Filters: --type T  --tag X  --since YYYY-MM-DD  --shareable
An <id> can be shortened to its first 4 or more characters.
`

const FILTERS = {
  type: { type: 'string' },
  tag: { type: 'string', multiple: true },
  since: { type: 'string' },
  shareable: { type: 'boolean' }
}
const LISTING = { ...FILTERS, limit: { type: 'string' }, json: { type: 'boolean' }, 'max-bytes': { type: 'string' } }

const usage = message => new RecallError('USAGE', message)

// Pasted text can hold escape sequences that would act on the terminal.
const printable = text => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')

function openStore() {
  const data = process.env.XDG_DATA_HOME || join(homedir(), '.local/share')
  return new Store(process.env.RECALL_DB || join(data, 'recall/recall.db'))
}

function withStore(work) {
  const store = openStore()
  try {
    return work(store)
  } finally {
    store.close()
  }
}

function positive(values, name) {
  if (values[name] === undefined) return undefined
  if (!/^[1-9]\d{0,8}$/.test(values[name])) throw usage(`--${name} needs a positive number.`)
  return Number(values[name])
}

function filters(values) {
  if (values.type !== undefined && !TYPES.includes(values.type)) throw usage(`Unknown type. Use one of: ${TYPES.join(', ')}.`)
  const tags = normalizeTags(values.tag)
  if (values.tag && tags.length !== 1) throw usage('Filter by one tag at a time.')
  let since
  if (values.since !== undefined) {
    const [, year, month, date] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(values.since) ?? []
    const start = new Date(year, month - 1, date)
    if (start.getDate() !== Number(date) || start.getMonth() !== month - 1) throw usage('--since needs a date like 2026-12-28.')
    since = start.toISOString()
  }
  const limit = positive(values, 'limit')
  return { type: values.type, tag: tags[0], since, shareable: values.shareable, limit }
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
  } catch {
    throw new RecallError('INVALID', 'The input is not valid UTF-8 text.')
  }
}

async function add({ values, positionals }) {
  const fromStdin = positionals.length === 1 && positionals[0] === '-'
  let entry
  let id
  let expected
  if (values.json && fromStdin) {
    let message
    try {
      message = JSON.parse(await readStdin())
    } catch (error) {
      if (error instanceof RecallError) throw error
    }
    if (message?.v !== 1) throw new RecallError('PROTOCOL', 'Unsupported message. The plugin and the recall command may be different versions.')
    ;({ id, expected, ...entry } = message)
    if (expected !== undefined && !(Array.isArray(expected) && expected.every(entry => Array.isArray(entry?.tags)))) {
      throw new RecallError('PROTOCOL', 'expected must be a list of entries.')
    }
  } else {
    if (!positionals.length) throw usage('Nothing to save. Give the text, or - to read it from standard input.')
    const text = fromStdin ? (await readStdin()).replace(/\r?\n$/, '') : positionals.join(' ')
    entry = { type: values.type, text, tags: values.tag, source: values.source, shareable: values.shareable }
  }
  id = withStore(store => {
    const replaces = id !== undefined && store.has(String(id))
    const saved = store.save(entry, id, expected)
    if (replaces) scrub(store)
    return saved
  })
  console.log(values.json ? JSON.stringify({ ok: true, id }) : `Saved ${id.slice(0, 8)}`)
}

// Prints { notes, more } in at most maxBytes bytes: the newest entries that fit,
// and whether any were left out. It is all ASCII, so a reader can count
// characters as bytes, and can split it anywhere.
function printCapped(options, maxBytes) {
  const notes = []
  const total = withStore(store => {
    let size = '{"notes":[],"more":false}\n'.length
    for (const entry of store.entries(options)) {
      const note = JSON.stringify(entry).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
      size += note.length + 1
      if (size > maxBytes) break
      notes.push(note)
    }
    return store.count(options)
  })
  console.log(`{"notes":[${notes.join(',')}],"more":${total > notes.length}}`)
}

// Prints the same as JSON.stringify(entries, null, 2), but reads each entry
// only once the reader has taken the last, so a list of any size fits in memory.
async function printJson(options) {
  const store = openStore()
  try {
    let before = '[\n  '
    for (const entry of store.entries(options)) {
      const text = before + JSON.stringify(entry, null, 2).replaceAll('\n', '\n  ')
      before = ',\n  '
      if (!process.stdout.write(text)) await new Promise(resolve => process.stdout.once('drain', resolve))
    }
    console.log(before === ',\n  ' ? '\n]' : '[]')
  } finally {
    store.close()
  }
}

function printEntries(values, words) {
  const options = filters(values)
  const maxBytes = positive(values, 'max-bytes')
  if (maxBytes !== undefined) {
    if (!values.json) throw usage('--max-bytes only applies with --json.')
    return printCapped({ ...options, words }, maxBytes)
  }
  if (values.json) return printJson({ ...options, words })
  const limit = options.limit ?? 50
  const { entries, total } = withStore(store => store.query({ ...options, words, limit }))
  for (const entry of entries) {
    const line = printable(entry.text.trim().split(/\r?\n/)[0])
    const title = [...line].length > 80 ? [...line].slice(0, 79).join('') + '…' : line
    const extra = [...entry.tags.map(tag => '#' + tag), ...(entry.shareable ? ['(shareable)'] : [])].join(' ')
    console.log(printable(`${entry.id.slice(0, 8)}  ${day(entry.created_at)}  ${entry.type.padEnd(4)}  ${title}${extra && '  ' + extra}`))
  }
  if (total > entries.length) console.error(`Showing ${entries.length} of ${total}. Use --limit to see more.`)
  if (!total) console.error('No entries found.')
}

function writeOut(path, content, force) {
  if (!force) {
    try {
      return writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (error.code === 'EEXIST') throw new RecallError('EXISTS', `${path} exists. Use --force to replace it.`)
      throw error
    }
  }
  // Renaming a new file over the old one also replaces a looser file mode.
  const dir = mkdtempSync(join(dirname(path), '.recall-'))
  try {
    const temp = join(dir, basename(path))
    writeFileSync(temp, content, { mode: 0o600 })
    renameSync(temp, path)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function exportCommand({ values, positionals }) {
  if (values.force && !values.out) throw usage('--force only applies with --out.')
  const options = filters(values)
  const { entries } = withStore(store => {
    const ids = positionals.length ? positionals.map(prefix => store.find(prefix).id) : undefined
    return store.query({ ...options, ids })
  })
  const markdown = exportEntries(entries.reverse())
  // A terminal would act on pasted escape sequences. Files and pipes get the exact text.
  if (!values.out) return process.stdout.write(process.stdout.isTTY ? markdown.split('\n').map(printable).join('\n') : markdown)
  writeOut(values.out, markdown, values.force)
  console.log(`Exported ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'} to ${values.out}`)
}

function scrub(store) {
  if (!store.scrub()) {
    console.error('Warning: the old text may stay in the database files, probably because another program is using them. Close it, then edit or delete any entry to try again.')
  }
}

function edit({ positionals }) {
  if (positionals.length !== 1) throw usage('Give one entry ID.')
  // The store is closed while the editor is open, so nothing is held.
  const entry = withStore(store => store.find(positionals[0]))
  const before = toEditFile(entry)
  const dir = mkdtempSync(join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'recall-'))
  const file = join(dir, `${entry.id.slice(0, 8)}.md`)
  writeFileSync(file, before, { mode: 0o600 })
  const editor = process.env.VISUAL || process.env.EDITOR || 'nvim'
  // Through a shell, because an editor setting may carry arguments.
  const result = spawnSync('sh', ['-c', `${editor} "$1"`, 'sh', file], { stdio: 'inherit' })
  const after = existsSync(file) ? readFileSync(file, 'utf8') : before
  if (after === before) {
    rmSync(dir, { recursive: true, force: true })
    if (result.status !== 0) throw new RecallError('EDITOR', `The editor failed: ${editor}`)
    return console.log('No changes.')
  }
  try {
    if (result.status !== 0) throw new RecallError('EDITOR', 'The editor reported an error, so nothing was changed.')
    withStore(store => {
      store.save(parseEditFile(after), entry.id, [entry])
      scrub(store)
    })
  } catch (error) {
    error.message += `\nYour edit is kept in ${file}`
    throw error
  }
  rmSync(dir, { recursive: true, force: true })
  console.log(`Updated ${entry.id.slice(0, 8)}`)
}

async function remove({ values, positionals }) {
  if (positionals.length !== 1) throw usage('Give one entry ID.')
  const entry = withStore(store => store.find(positionals[0]))
  if (!values.yes) {
    if (!process.stdin.isTTY) throw usage('Add --yes to delete without a prompt.')
    const prompt = createInterface({ input: process.stdin, output: process.stderr })
    const answer = await prompt.question(`Delete "${printable(entry.text).trim().slice(0, 60)}"? [y/N] `)
    prompt.close()
    if (!/^y(es)?$/i.test(answer.trim())) return console.log('Kept.')
  }
  withStore(store => {
    store.remove(entry.id)
    scrub(store)
  })
  console.log(`Deleted ${entry.id.slice(0, 8)}`)
}

// Reads a dictated phrase and prints what the dictation tool should type.
// "Open recall" opens the overlay. An open overlay gets the phrase itself.
// Whatever goes wrong, the phrase is printed, so dictation never loses text.
const OPEN_PHRASE = /^(?:(?:hey|please) )?(?:open|launch|start) (?:the )?(?:re[ -]?call|recoil)(?: (?:as |an? )?(til|till|t i l|t l|fix|read|red|reed|review|reeve|tasks?|test|tusk|tass|to do|todo))?$/
const NOTES_PHRASE = /^(?:(?:hey|please) )?(?:open|launch|start|show) (?:the |my )?(?:re[ -]?call|recoil) (?:notes?|list)$/

function shell(...args) {
  // Dictation tools may run this with almost no environment.
  const env = { ...process.env }
  env.OMARCHY_PATH ||= '/usr/share/omarchy'
  env.XDG_RUNTIME_DIR ||= `/run/user/${process.getuid()}`
  env.PATH = `${env.OMARCHY_PATH}/bin:${env.PATH || '/usr/bin:/bin'}`
  const result = spawnSync('omarchy-shell', ['shell', ...args], { env, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })
  return result.status === 0 ? result.stdout.trim() : ''
}

async function voice({ positionals }) {
  if (positionals.length) throw usage('voice reads the phrase from standard input.')
  const text = await readStdin()
  const plugin = process.env.RECALL_PLUGIN || 'io.github.j3ffjessie.recall'
  const plain = text.toLowerCase().replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (NOTES_PHRASE.test(plain) && shell('summon', plugin, 'notes') === 'ok') return
  const open = OPEN_PHRASE.exec(plain)
  if (open && shell('summon', plugin, '{}') === 'ok') {
    if (open[1]) shell('call', plugin, 'hear', `recall ${open[1]}`)
    return
  }
  if (text.trim() && shell('call', plugin, 'hear', text) === 'ok') return
  process.stdout.write(text)
}

const COMMANDS = {
  add: {
    run: add,
    options: {
      type: { type: 'string' },
      tag: { type: 'string', multiple: true },
      source: { type: 'string' },
      shareable: { type: 'boolean' },
      json: { type: 'boolean' }
    }
  },
  list: {
    run: ({ values, positionals }) => {
      if (positionals.length) throw usage('list takes no words. Use: recall search <words...>')
      return printEntries(values, [])
    },
    options: LISTING
  },
  search: {
    run: ({ values, positionals }) => {
      const words = positionals.flatMap(word => word.split(/\s+/)).filter(Boolean)
      if (!words.length) throw usage('Give at least one word to search for.')
      return printEntries(values, words)
    },
    options: LISTING
  },
  export: { run: exportCommand, options: { ...FILTERS, out: { type: 'string' }, force: { type: 'boolean' } } },
  edit: { run: edit, options: {} },
  voice: { run: voice, options: {} },
  rm: { run: remove, options: { yes: { type: 'boolean', short: 'y' } } }
}

function report(error, json) {
  let { code, message } = error
  if ((error.errcode & 0xff) === 5) [code, message] = ['DB_BUSY', 'The database is busy. Try again.']
  if (json) console.log(JSON.stringify({ ok: false, error: { code: String(code ?? 'FAILED'), message } }))
  else console.error(`recall: ${message}`)
  process.exitCode = code === 'USAGE' ? 2 : 1
}

// `recall list | head` closes the pipe early, which is not an error.
process.stdout.on('error', error => process.exit(error.code === 'EPIPE' ? 0 : 1))

const [name, ...args] = process.argv.slice(2)
if (!name || ['help', '--help', '-h'].includes(name)) {
  console.log(USAGE)
} else {
  try {
    const command = Object.hasOwn(COMMANDS, name) && COMMANDS[name]
    if (!command) throw usage(`Unknown command: ${name}\n\n${USAGE}`)
    let parsed
    try {
      parsed = parseArgs({ args, options: command.options, allowPositionals: true })
    } catch (error) {
      throw usage(error.message)
    }
    await command.run(parsed)
  } catch (error) {
    report(error, name === 'add' && args.includes('--json'))
  }
}
