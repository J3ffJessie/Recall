import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { TYPES, normalizeTags } from '../helper/store.mjs'
import { sandbox } from './helpers.mjs'

const model = createRequire(import.meta.url)('../CaptureModel.js')
const plugin = new URL('../', import.meta.url)

test('the plugin and helper agree on types and tags', () => {
  assert.deepEqual(model.TYPES, TYPES)
  const tags = '#DNS, net  dns ,,# constructor'
  assert.deepEqual(model.parseTags(tags).sort(), normalizeTags(tags))
  assert.deepEqual(model.parseTags(undefined), [])
})

test('the real helper accepts the message', async () => {
  const { recall } = sandbox()
  const id = model.newId()
  const draft = { type: 'fix', text: '<img src=x>\n$(id) "q"', tags: 'b #a', source: ' https://x.test ', shareable: true }
  const { code, out } = await recall(['add', '--json', '-'], { input: model.message(id, draft) })
  assert.deepEqual(model.parseReply(code, out), { ok: true })
  const [{ created_at, updated_at, ...entry }] = await recall.json('list')
  assert.deepEqual(entry, { id, type: 'fix', text: draft.text, tags: ['a', 'b'], source: 'https://x.test', shareable: true })
  assert.equal(JSON.parse(model.message(id, { text: 'x', source: ' ' })).source, null)
})

test('an edit replaces what was opened or sent before, and nothing else', async () => {
  const { recall } = sandbox()
  const id = model.newId()
  const send = async (draft, expected) => {
    const { code, out } = await recall(['add', '--json', '-'], { input: model.message(id, draft, expected) })
    return model.parseReply(code, out)
  }
  const list = () => recall.json('list')
  // The tags sort differently here than in SQLite, and the source is trimmed.
  const first = { type: 'fix', text: 'one', tags: '\u{1f9e0} \uff5e b a', source: ' https://x.test ', shareable: true }
  assert.equal((await send(first)).ok, true)
  const expected = [model.noteContent((await list())[0])]

  // This save works, but suppose the overlay gave up waiting for the reply.
  const second = { ...first, text: 'two' }
  assert.equal((await send(second, expected)).ok, true)
  expected.push(model.draftContent(second))
  const third = { ...second, text: 'three', tags: 'c' }
  assert.equal((await send(third, expected)).ok, true, 'a retry is not a conflict')

  // Someone else changes only a tag.
  await send({ ...third, tags: 'c d' })
  const theirs = await list()
  assert.equal((await send({ ...third, text: 'four' }, [model.draftContent(third)])).code, 'CONFLICT')
  assert.deepEqual(await list(), theirs)
  await recall(['rm', id, '--yes'])
  assert.equal((await send(third, [model.draftContent(third)])).code, 'NOT_FOUND')
  assert.deepEqual(await list(), [])
  for (const bad of [{}, 'x', [null], [{}]]) assert.equal((await send(third, bad)).code, 'PROTOCOL')
})

test('IDs are valid and distinct', () => {
  const ids = new Set(Array.from({ length: 1000 }, model.newId))
  assert.equal(ids.size, 1000)
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('only a clean exit with an ok reply counts as saved', () => {
  const ok = '{"ok":true,"id":"x"}\n'
  assert.equal(model.parseReply(0, ok).ok, true)
  assert.deepEqual(model.parseReply(1, '{"ok":false,"error":{"code":"DB_BUSY","message":"m"}}'), { ok: false, code: 'DB_BUSY', message: 'm' })
  for (const [code, out] of [[1, ok], [0, ''], [0, 'garbage'], [0, 'null'], [0, '{"ok":"yes"}'], [127, ''], [0, '{"ok":false}']]) {
    assert.equal(model.parseReply(code, out).code, 'REPLY', `${code} ${out}`)
  }
})

test('every save-state transition', () => {
  const ok = { ok: true }
  const bad = { ok: false }
  const table = [
    ['editing', 'submit', null, 'saving', 'start'],
    ['editing', 'dismiss', null, 'editing', 'close'],
    ['editing', 'timeout', null, 'editing', ''],
    ['editing', 'finished', ok, 'editing', ''],
    ['saving', 'submit', null, 'saving', ''],
    ['saving', 'dismiss', null, 'saving', ''],
    ['saving', 'timeout', null, 'stopping', 'stop'],
    ['saving', 'finished', ok, 'editing', 'saved'],
    ['saving', 'finished', bad, 'editing', 'fail'],
    ['stopping', 'submit', null, 'stopping', ''],
    ['stopping', 'dismiss', null, 'stopping', ''],
    ['stopping', 'timeout', null, 'stopping', ''],
    ['stopping', 'finished', ok, 'editing', 'saved'],
    ['stopping', 'finished', bad, 'editing', 'fail']
  ]
  for (const [phase, event, reply, nextPhase, action] of table) {
    assert.deepEqual(model.step(phase, event, reply), { phase: nextPhase, action }, `${phase} ${event}`)
  }
})

test('every string the overlay asks for exists', () => {
  const strings = JSON.parse(readFileSync(new URL('i18n/en.json', plugin), 'utf8'))
  const qml = ['Capture.qml', 'NotesView.qml', 'KeysView.qml', 'BarWidget.qml'].map(name => readFileSync(new URL(name, plugin), 'utf8')).join('')
  const keys = [...qml.matchAll(/(?:strings|translations)\.t\("([^"]+)"\)/g)].map(match => match[1])
  assert.ok(keys.length > 4)
  for (const key of ['error.CONFLICT', 'error.NOT_FOUND', ...keys, ...TYPES.map(type => 'type.' + type)]) assert.ok(key in strings, key)
})

test('every Text in the overlay shows plain text', () => {
  const qml = ['Capture.qml', 'NotesView.qml', 'KeysView.qml', 'BarWidget.qml'].map(name => readFileSync(new URL(name, plugin), 'utf8')).join('')
  const count = pattern => (qml.match(pattern) ?? []).length
  assert.equal(count(/\bText \{/g), count(/textFormat: Text\.PlainText/g))
  assert.equal(count(/\bTextArea \{/g), count(/textFormat: TextEdit\.PlainText/g))
})

test('the key setup shows what is bound and suggests free keys for the rest', () => {
  const bind = (modmask, key, description) => ({ modmask, key, keycode: 0, description })
  const parse = (...binds) => model.parseBinds(0, JSON.stringify(binds))
  const id = 'io.github.j3ffjessie.recall'
  const [capture, notes] = readFileSync(new URL('README.md', plugin), 'utf8').match(/^o\.bind\(.*$/gm)
  assert.equal(model.bindLines([], id), `${capture}\n${notes}`, 'the same lines as in the README')

  const both = parse(bind(64, 'n', 'Recall capture'), bind(72, 'N', 'Recall notes'))
  assert.deepEqual(model.boundKeys(both), { capture: 'SUPER + N', notes: 'SUPER + ALT + N' })
  assert.equal(model.bindLines(both, id), '')

  const moved = parse(bind(69, 'F12', 'Recall capture'), bind(72, 'N', 'Mine'))
  assert.deepEqual(model.boundKeys(moved), { capture: 'SUPER + CTRL + SHIFT + F12', notes: '' })
  assert.equal(model.bindLines(moved, id), notes.replace('SUPER + ALT + N', 'SUPER + CTRL + ALT + N'))

  for (const [code, out] of [[1, '[]'], [0, ''], [0, 'null'], [0, '{}'], [0, '[null]']]) assert.equal(model.parseBinds(code, out), null)
})

test('spoken commands', () => {
  const command = text => { const found = model.parseVoice(text); return found && [found.command, found.value] }
  const table = {
    'Recall fix.': ['type', 'fix'], 'recall a task': ['type', 'task'], 'Recall, to-do': null, 'Recall to do.': ['type', 'task'],
    'recall T.I.L.': ['type', 'til'], 'Re-call set type to read': ['type', 'read'], 'recall type fix': ['type', 'fix'],
    'recall tags DNS and Network.': ['tags', 'dns, network'], 'Recall tag node.js, home lab': ['tags', 'node.js, home, lab'],
    'recall tags': ['focus', 'tags'], 'recall text': ['focus', 'text'], 'Recall source link.': ['focus', 'source'],
    'recall source Example dot com slash docs.': ['source', 'https://example.com/docs'],
    'recall link https colon slash slash X dot test slash A': ['source', 'https://x.test/A'],
    'recall source the blue book.': null, 'Recall source control was broken after the upgrade.': null,
    'Recall link aggregation doubled throughput.': null, 'Recall tags in HTML must be closed.': null, 'Recall tags are broken.': null,
    'recall tags one two three four five': ['tags', 'one, two, three, four, five'], 'recall tags one two three four five six': null,
    'Recall T L.': ['type', 'til'], 'Recall test': ['type', 'task'], 'Recall Reeve.': ['type', 'read'], 'Recoil fix': ['type', 'fix'],
    'Recall that shareable': null, 'recall private': ['shareable', false], 'Recall Source Example.com slash Docs.': ['source', 'https://example.com/Docs'],
    'recall shareable': ['shareable', true], 'Recall, not shareable.': ['shareable', false],
    'recall save': ['save', null], 'recall safe.': ['save', null], 'recall close': ['close', null], 'recall clear': ['clear', null],
    'Recall that the router was down.': null, 'recall': null, 'I recall fix': null, 'recalls fix': null, 'fix': null, 'save': null,
    'recall fix\nmore': null, 'Recall tasks from Monday': null, 'recall saving money': null
  }
  for (const [text, expected] of Object.entries(table)) assert.deepEqual(command(text), expected, text)
})

test('spoken commands in the notes view', () => {
  const command = (text, view) => { const found = model.parseVoice(text, view); return found && [found.command, found.value] }
  for (const view of ['capture', 'notes']) {
    assert.deepEqual(command('Recall notes.', view), ['notes', null])
    assert.deepEqual(command('recall show my notes', view), ['notes', null])
    assert.deepEqual(command('recall new note', view), ['new', null])
    assert.deepEqual(command('recall close', view), ['close', null])
  }
  const table = {
    'recall open': ['open', null], 'Recall edit this.': ['open', null], 'recall next': ['move', 1], 'recall previous': ['move', -1],
    'recall new': ['new', null], 'recall fix': ['filter', 'fix'], 'Recall tags DNS and network.': ['filter', 'dns network'], 'recall clear': ['clear', null]
  }
  for (const [text, expected] of Object.entries(table)) assert.deepEqual(command(text, 'notes'), expected, text)
  // Nothing in the notes view saves or deletes by voice, and moving is no command in the form.
  for (const text of ['recall save', 'recall delete', 'recall shareable', 'recall text']) assert.equal(command(text, 'notes'), null, text)
  for (const text of ['recall open', 'recall next', 'recall new']) assert.equal(command(text, 'capture'), null, text)
})

test('notes are filtered by every word in text, tags, source and type', () => {
  const notes = [
    { id: '1', type: 'fix', text: 'Router lease\nstatic', tags: ['dns'], source: null },
    { id: '2', type: 'til', text: 'fixture', tags: [], source: 'https://X.test' }
  ]
  const found = text => model.filterNotes(notes, text).map(note => note.id).join('')
  assert.equal(found(''), '12')
  assert.equal(found('  STATIC dns '), '1')
  assert.equal(found('x.test'), '2')
  assert.equal(found('til'), '2')
  assert.equal(found('dns til'), '')
  assert.equal(found('.*'), '')
})

test('a list reply is a list or nothing', () => {
  assert.deepEqual(model.parseNotes(0, '{"notes":[],"more":false}'), { notes: [], more: false })
  assert.equal(model.parseNotes(0, '{"notes":[],"more":true}').more, true)
  for (const [code, output] of [[1, '{"notes":[]}'], [0, ''], [0, '{}'], [0, '[]'], [0, 'null'], [0, '{"notes":[']]) assert.equal(model.parseNotes(code, output), null)
})

test('output past the limit is dropped, and stays dropped', () => {
  const output = model.collector(5)
  assert.equal(output.add('abc'), true)
  assert.equal(output.add('de'), true)
  assert.equal(output.text(), 'abcde')
  assert.equal(output.add('f'), false)
  assert.equal(output.text(), '')
  assert.equal(output.add(''), false)
  assert.equal(output.text(), '')
})

test('a note becomes a draft and back', () => {
  const note = { id: 'a', type: 'fix', text: 'x', tags: ['a', 'b'], source: null, shareable: true }
  assert.deepEqual(JSON.parse(model.message('a', model.noteDraft(note))), { v: 1, ...note })
  assert.equal(model.title('\n\n  first \nsecond'), 'first')
})

test('only fast or pasted input counts as dictated', () => {
  assert.equal(model.isDictated(10, 1, 0), true)
  assert.equal(model.isDictated(10, 10, 90), true)
  assert.equal(model.isDictated(10, 10, 700), false, '14 characters a second')
  assert.equal(model.isDictated(1, 1, 0), false)
})

test('the inserted text is found wherever it lands', () => {
  assert.deepEqual(model.insertion('', 'abc'), { start: 0, text: 'abc' })
  assert.deepEqual(model.insertion('ab', 'aXb'), { start: 1, text: 'X' })
  const repeated = model.insertion('aa', 'aaaa')
  assert.equal('aaaa'.slice(0, repeated.start) + 'aaaa'.slice(repeated.start + repeated.text.length), 'aa')
  for (const [before, after] of [['abc', 'ab'], ['abc', 'abc'], ['abc', 'xyzw']]) assert.equal(model.insertion(before, after), null)
})
