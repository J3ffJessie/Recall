import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Store } from '../helper/store.mjs'
import { CLI, run, sandbox } from './helpers.mjs'
import { parseEditFile, toEditFile } from '../helper/markdown.mjs'

// Writes an executable editor script and returns its path.
function editor(dir, body) {
  const path = join(dir, 'editor.sh')
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

const texts = async (recall, ...args) => (await recall.json(...args)).map(entry => entry.text).sort()

describe('cli', { concurrency: 4 }, () => {
test('list and search filter entries', async () => {
  const { recall } = sandbox()
  await recall(['add', 'Outlook error 0x80070005', '--type', 'fix', '--tag', 'mail,windows', '--shareable'])
  await recall(['add', 'disk is 100% full', '--tag', 'linux'])
  await recall(['add', 'disk is 1000 GB', '--type', 'read', '--source', 'https://example.test/disks'])
  assert.deepEqual(await texts(recall, 'search', '80070005'), ['Outlook error 0x80070005'])
  assert.deepEqual(await texts(recall, 'search', '100%'), ['disk is 100% full'])
  assert.deepEqual(await texts(recall, 'search', '1_0'), [])
  assert.deepEqual(await texts(recall, 'search', 'ERROR', 'mail'), ['Outlook error 0x80070005'])
  assert.deepEqual(await texts(recall, 'search', 'example.test'), ['disk is 1000 GB'])
  assert.deepEqual(await texts(recall, 'list', '--type', 'fix'), ['Outlook error 0x80070005'])
  assert.deepEqual(await texts(recall, 'list', '--tag', '#Linux'), ['disk is 100% full'])
  assert.deepEqual(await texts(recall, 'list', '--shareable'), ['Outlook error 0x80070005'])
  assert.equal((await recall.json('list', '--since', '2020-01-01')).length, 3)
  assert.equal((await recall.json('list', '--since', '2999-01-01')).length, 0)
  const limited = await recall(['list', '--limit', '1'])
  assert.equal(limited.out.trim().split('\n').length, 1)
  assert.match(limited.err, /Showing 1 of 3/)
})

test('--since starts at local midnight', async () => {
  const { recall } = sandbox()
  await recall(['add', 'x'])
  for (const TZ of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const today = new Date().toLocaleDateString('sv', { timeZone: TZ })
    const { out } = await recall(['list', '--json', '--since', today], { env: { TZ } })
    assert.equal(JSON.parse(out).length, 1, TZ)
  }
})

test('listing removes terminal control characters', async () => {
  const { recall } = sandbox()
  await recall.save({ text: 'a\u001b[31mred\u0007\u009b' })
  assert.doesNotMatch((await recall(['list'])).out, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/)
})

test('bad usage exits 2', async () => {
  const { recall } = sandbox()
  for (const args of [['nope'], ['add'], ['list', 'word'], ['search'], ['list', '--since', '2026-02-31'], ['list', '--limit', '0'], ['list', '--max-bytes', '900'], ['list', '--json', '--max-bytes', '0'], ['list', '--type', 'x'], ['list', '--bogus'], ['rm'], ['export', '--force'], ['export', '--tag', '#'], ['export', '--tag', ''], ['export', '--type', ''], ['constructor']]) {
    assert.equal((await recall(args)).code, 2, args.join(' '))
  }
  assert.equal((await recall([])).code, 0)
})

test('IDs can be shortened, and an ambiguous prefix changes nothing', async () => {
  const { recall } = sandbox()
  const ids = ['aaaa1111-0000-4000-8000-000000000001', 'aaaa2222-0000-4000-8000-000000000002']
  for (const id of ids) await recall.save({ id, text: id })
  const ambiguous = await recall(['rm', 'aaaa', '--yes'])
  assert.equal(ambiguous.code, 1)
  for (const id of ids) assert.match(ambiguous.err, new RegExp(id))
  assert.equal((await recall.json('list')).length, 2)
  assert.equal((await recall(['rm', 'aaa', '--yes'])).code, 1)
  assert.equal((await recall(['rm', 'bbbb', '--yes'])).code, 1)
  assert.equal((await recall(['rm', 'aaaa1'])).code, 2, 'needs --yes without a terminal')
  assert.equal((await recall(['rm', 'AAAA1', '--yes'])).code, 0)
  assert.deepEqual(await texts(recall, 'list'), [ids[1]])
})

test('edit changes every field and keeps the ID and creation date', async () => {
  const { dir, recall } = sandbox()
  await recall(['add', 'old'])
  const [before] = await recall.json('list')
  const script = editor(dir, `[ "$1" = --flag ] || exit 9
[ "$(stat -c %a "$2")" = 600 ] || exit 8
printf 'type: fix\\ntags: b, a\\nsource: https://x.test\\nshareable: yes\\n---\\n---\\nnew\\n' > "$2"`)
  const { code, err } = await recall(['edit', before.id.slice(0, 6)], { env: { EDITOR: `${script} --flag`, XDG_RUNTIME_DIR: dir } })
  assert.equal(code, 0, err)
  const [after] = await recall.json('list')
  assert.deepEqual({ ...after, updated_at: 0 }, { ...before, type: 'fix', tags: ['a', 'b'], source: 'https://x.test', shareable: true, text: '---\nnew', updated_at: 0 })
  assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('recall-')), [], 'temp files are removed')
})

test('an invalid or failed edit changes nothing and keeps the work', async () => {
  const { dir, recall } = sandbox()
  await recall(['add', 'old'])
  const [before] = await recall.json('list')
  for (const body of ['echo nonsense > "$1"', 'sed -i s/til/note/ "$1"', 'echo more >> "$1"; exit 1']) {
    const { code, err } = await recall(['edit', before.id], { env: { EDITOR: editor(dir, body), XDG_RUNTIME_DIR: dir } })
    assert.equal(code, 1)
    assert.ok(existsSync(/kept in (.*)/.exec(err)[1]), err)
    assert.deepEqual(await recall.json('list'), [before])
  }
  const unchanged = await recall(['edit', before.id], { env: { EDITOR: 'true', XDG_RUNTIME_DIR: dir } })
  assert.match(unchanged.out, /No changes/)
  assert.equal((await recall(['edit', before.id], { env: { EDITOR: 'no-such-editor', XDG_RUNTIME_DIR: dir } })).code, 1)
  assert.deepEqual(await recall.json('list'), [before])
})

test('an entry changed or deleted while the editor is open is never overwritten', async () => {
  const { dir, db, recall } = sandbox()
  // Another program may change an entry without touching updated_at.
  const sql = statement => `sqlite3 "${db}" "PRAGMA foreign_keys = ON; ${statement}"`
  const changes = {
    text: id => `echo '{"v":1,"id":"${id}","text":"theirs"}' | "${process.execPath}" "${CLI}" add --json - >/dev/null`,
    'text only': () => sql("UPDATE entries SET text = 'theirs'"),
    tags: () => sql("INSERT INTO entry_tags SELECT seq, 'theirs' FROM entries"),
    deleted: () => sql('DELETE FROM entries')
  }
  for (const [name, change] of Object.entries(changes)) {
    await recall(['add', 'old'])
    const [before] = await recall.json('list')
    const { code, out, err } = await recall(['edit', before.id], {
      env: { EDITOR: editor(dir, `${change(before.id)} || exit 9\nsed -i s/old/mine/ "$1"`), XDG_RUNTIME_DIR: dir }
    })
    assert.equal(code, 1, name)
    assert.equal(out, '', name)
    assert.match(err, name === 'deleted' ? /was deleted in the meantime/ : /was changed in the meantime/)
    assert.match(readFileSync(/kept in (.*)/.exec(err)[1], 'utf8'), /mine/)
    const after = await recall.json('list')
    if (name === 'deleted') assert.deepEqual(after, [])
    else {
      assert.equal(after.length, 1)
      assert.match(JSON.stringify(after), /theirs/)
      assert.doesNotMatch(JSON.stringify(after), /mine/)
      await recall(['rm', before.id, '--yes'])
    }
  }
})

test('the edit file round-trips awkward text', () => {
  for (const text of ['a', 'a\n', '\n---\nb\n\n', 'type: x\r\nb']) {
    const entry = { type: 'til', tags: ['a', 'b'], source: null, shareable: false, text }
    assert.equal(parseEditFile(toEditFile(entry)).text, text)
  }
})

test('export writes Markdown with one marker per entry', async () => {
  const { dir, recall } = sandbox()
  await recall(['add', '# My heading\n\nbody', '--source', 'https://x.test/a b', '--tag', 'k8s', '--shareable'])
  await recall(['add', 'second', '--source', '[c](javascript:alert(1))'])
  const { out } = await recall(['export'])
  assert.equal(out.match(/^<!-- recall:[0-9a-f-]{36} -->$/gm).length, 2)
  assert.match(out, /^## \d{4}-\d\d-\d\d til$/m)
  assert.match(out, /Tags: #k8s {2}\nSource: <https:\/\/x\.test\/a%20b> {2}\nShareable: yes\n\n# My heading\n\nbody\n/)
  assert.match(out, /Source: `\[c\]\(javascript:alert\(1\)\)`/)
  assert.ok(out.indexOf('My heading') < out.indexOf('second'), 'oldest first')

  const [{ id }] = await recall.json('list')
  assert.doesNotMatch((await recall(['export', id.slice(0, 8)])).out, /My heading/)
  assert.doesNotMatch((await recall(['export', '--shareable'])).out, /second/)

  const file = join(dir, 'out.md')
  assert.equal((await recall(['export', '--out', file])).code, 0)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal((await recall(['export', '--out', file])).code, 1)
  writeFileSync(file, 'old')
  chmodSync(file, 0o644)
  assert.equal((await recall(['export', '--out', file, '--force'])).code, 0)
  assert.equal(readFileSync(file, 'utf8'), out)
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(dir).sort(), ['data', 'out.md'])
})

test('capture, listing and export work with no network', async () => {
  const { db } = sandbox()
  for (const args of [['add', 'offline'], ['list'], ['search', 'off'], ['export']]) {
    const { code, out, err } = await run('unshare', ['-rn', process.execPath, CLI, ...args], { env: { RECALL_DB: db } })
    assert.equal(code, 0, err)
    assert.ok(args[0] === 'add' || out.includes('offline'))
  }
})

test('the helper uses no network module and no package', () => {
  const dir = new URL('../helper/', import.meta.url)
  const allowed = /^(\.\/[a-z]+\.mjs|node:(child_process|crypto|fs|os|path|readline\/promises|sqlite|util))$/
  for (const name of readdirSync(dir).filter(name => name.endsWith('.mjs'))) {
    const source = readFileSync(new URL(name, dir), 'utf8')
    for (const [, specifier] of source.matchAll(/^import\b.*?['"]([^'"]+)['"]/gm)) assert.match(specifier, allowed)
    assert.doesNotMatch(source, /\bfetch\(|WebSocket|import\(|require\(/)
  }
})

test('saving over an entry leaves none of the old text in the files', async () => {
  const { db, recall } = sandbox()
  const id = '11111111-1111-4111-8111-111111111111'
  await recall.save({ id, text: 'SECRETWORD ' + 'x'.repeat(9000) })
  assert.equal((await recall.save({ id, text: 'clean' })).code, 0)
  assert.equal((await recall.json('list')).length, 1)
  for (const file of [db, db + '-wal']) if (existsSync(file)) assert.ok(!readFileSync(file).includes('SECRETWORD'), file)
})

test('voice opens the overlay, hands it phrases, and otherwise prints them unchanged', async () => {
  const { dir, recall } = sandbox()
  mkdirSync(join(dir, 'bin'))
  const log = join(dir, 'calls')
  // Answers like the shell, from a list with one answer per call.
  writeFileSync(join(dir, 'bin/omarchy-shell'), `#!/bin/bash
printf '%s|' "$@" >>"${log}"; echo >>"${log}"
read -r answer <"${dir}/answers"; sed -i 1d "${dir}/answers"; [ "$answer" = fail ] && exit 1; echo "$answer"`)
  chmodSync(join(dir, 'bin/omarchy-shell'), 0o755)
  const say = async (input, ...answers) => {
    writeFileSync(join(dir, 'answers'), answers.join('\n') + '\n')
    writeFileSync(log, '')
    const { code, out } = await recall(['voice'], { input, env: { OMARCHY_PATH: dir, RECALL_PLUGIN: 'x.y' } })
    assert.equal(code, 0)
    return [out, readFileSync(log, 'utf8')]
  }
  assert.deepEqual(await say('Open recall.', 'ok'), ['', 'shell|summon|x.y|{}|\n'])
  assert.deepEqual(await say('open recall a fix', 'ok', 'ok'), ['', 'shell|summon|x.y|{}|\nshell|call|x.y|hear|recall fix|\n'])
  assert.deepEqual(await say('Open Recall test.', 'ok', 'ok'), ['', 'shell|summon|x.y|{}|\nshell|call|x.y|hear|recall test|\n'])
  assert.deepEqual(await say('Open recall notes.', 'ok'), ['', 'shell|summon|x.y|notes|\n'])
  assert.deepEqual(await say('Show my recall notes', 'ok'), ['', 'shell|summon|x.y|notes|\n'])
  assert.deepEqual(await say(' $(id) "q" ', 'ok'), ['', 'shell|call|x.y|hear| $(id) "q" |\n'])
  assert.equal((await say('Hello there. ', 'closed'))[0], 'Hello there. ')
  assert.equal((await say('Hello', 'unknown'))[0], 'Hello')
  assert.equal((await say('Open recall.', 'fail', 'fail'))[0], 'Open recall.')
  assert.equal((await say('Open recall election news', 'closed'))[0], 'Open recall election news')
  assert.deepEqual(await say('', 'closed'), ['', ''])
})
})

test('--max-bytes keeps the newest entries that fit, in ASCII', async () => {
  const { recall } = sandbox()
  const texts = ['oldest', 'é🧠\u2028"\\'.repeat(50), 'x'.repeat(300), 'newest']
  for (const text of texts) await recall.save({ text })
  const all = await recall.json('list')
  const full = (await recall(['list', '--json', '--max-bytes', '100000'])).out
  assert.match(full, /^[\x20-\x7e]*\n$/)
  assert.deepEqual(JSON.parse(full), { notes: all, more: false })
  // The exact size at which each entry starts to fit, and one byte less.
  const sizes = JSON.parse(full).notes.map(note => JSON.stringify(note).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).length + 1)
  let max = '{"notes":[],"more":false}\n'.length
  await Promise.all(sizes.flatMap((size, index) => {
    max += size
    return [[max - 1, index], [max, index + 1]]
  }).map(async ([limit, count]) => {
    const { out, code } = await recall(['list', '--json', '--max-bytes', String(limit)])
    assert.equal(code, 0)
    assert.ok(Buffer.byteLength(out) <= limit, `${out.length} bytes, at most ${limit}`)
    assert.deepEqual(JSON.parse(out), { notes: all.slice(0, count), more: count < all.length })
  }))
  const limited = JSON.parse((await recall(['list', '--json', '--limit', '2', '--max-bytes', '100000'])).out)
  assert.deepEqual(limited, { notes: all.slice(0, 2), more: true })
})

test('--json prints every entry without holding them all in memory', async () => {
  const { db, recall } = sandbox()
  assert.equal((await recall(['list', '--json'])).out, '[]\n')
  const store = new Store(db)
  const texts = ['line\nbreak \u2028 "é🧠"', ...Array.from({ length: 300 }, (_, i) => `${i} ` + 'é'.repeat(99000))]
  for (const text of texts) store.save({ text, tags: ['b', 'a'] })
  const { entries } = store.query()
  store.close()
  const { code, out } = await recall(['list', '--json'], { env: { NODE_OPTIONS: '--max-old-space-size=24' } })
  assert.equal(code, 0)
  assert.ok(out === JSON.stringify(entries, null, 2) + '\n', 'the same bytes as printing the whole list at once')
})
