// The install scripts in a throwaway home, with stand-ins for the shell and Hyprland.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { run, tempDir } from './helpers.mjs'

const repo = new URL('..', import.meta.url).pathname
const ORIGINAL = '-- mine\no.bind("SUPER + X", nil, "x")\n'

const STUBS = {
  // Reports the build that is on disk, as the real overlay reports its own.
  'omarchy-shell': `plugin=$HOME/.config/omarchy/plugins/io.github.j3ffjessie.recall/manifest.json
case $2 in
  ping) echo ok ;;
  listPlugins) [ -f "$plugin" ] && echo '[{"id":"io.github.j3ffjessie.recall","enabled":true}]' || echo '[]' ;;
  call) [ -f "$plugin" ] && [ -z "$BROKEN" ] && jq -c '{build: (.entryPoints.overlay | split("/")[0])}' "$plugin" || echo unknown ;;
esac`,
  'omarchy-plugin-enable': ':',
  'omarchy-plugin-disable': ':',
  'omarchy-plugin-remove': 'rm -r "$HOME/.config/omarchy/plugins/$1"',
  hyprctl: `case $1 in
  binds) grep -q '>>> io.github.j3ffjessie.recall' "$HOME/.config/hypr/bindings.lua" && [ -z "$NO_KEY" ] && echo '[{"modmask":64,"key":"N","description":"Recall capture"},{"modmask":72,"key":"N","description":"Recall notes"}]' || echo "\${TAKEN:-[]}" ;;
esac`,
  // Fails on one chosen call, to stop an install halfway.
  mv: `n=$(($(cat "$HOME/moves" 2>/dev/null || echo 0) + 1)); echo $n >"$HOME/moves"
[ "$n" = "$FAIL_MOVE" ] && exit 1
exec /usr/bin/mv "$@"`,
  sleep: ':'
}

function home(bindings = ORIGINAL) {
  const dir = tempDir()
  for (const path of ['stubs', '.config/hypr', '.config/omarchy/plugins']) mkdirSync(join(dir, path), { recursive: true })
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(dir, 'stubs', name), `#!/bin/bash\n${body}\n`)
    chmodSync(join(dir, 'stubs', name), 0o755)
  }
  const key = join(dir, '.config/hypr/bindings.lua')
  writeFileSync(key, bindings)
  writeFileSync(join(dir, '.config/omarchy/shell.json'), '{}')
  const source = join(dir, 'source')
  mkdirSync(source)
  for (const name of ['install.sh', 'uninstall.sh', 'bin', 'helper', 'Capture.qml', 'NotesView.qml', 'KeysView.qml', 'BarWidget.qml', 'CaptureModel.js', 'i18n', 'manifest.json']) cpSync(join(repo, name), join(source, name), { recursive: true })
  const script = (name, args = [], env = {}) => {
    writeFileSync(join(dir, 'moves'), '0')
    return run(join(source, name), args, { env: { HOME: dir, XDG_DATA_HOME: '', RECALL_DB: '', RECALL_TEST_SKIP_LINT: '1', PATH: `${dir}/stubs:${process.env.PATH}`, ...env } })
  }
  // Every installed file with its content, without backups and test files.
  const snapshot = () => Object.fromEntries(readdirSync(dir, { recursive: true })
    .filter(path => !/^(source|stubs|moves)|\.bak\./.test(path) && statSync(join(dir, path)).isFile())
    .map(path => [path, readFileSync(join(dir, path), 'utf8')]))
  return { dir, source, key, script, snapshot }
}

describe('install', { concurrency: 4 }, () => {
  test('install, then uninstall, restores the bindings exactly', async () => {
    for (const bindings of [ORIGINAL, 'no newline at the end', '']) {
      const { key, script, snapshot } = home(bindings)
      const before = snapshot()
      const installed = await script('install.sh')
      assert.equal(installed.code, 0, installed.err)
      assert.match(readFileSync(key, 'utf8'), /SUPER \+ N/)
      assert.equal((await script('uninstall.sh')).code, 0)
      assert.deepEqual(snapshot(), before)
    }
  })

  test('removing the key never joins the lines around it', async () => {
    const { key, script } = home()
    await script('install.sh')
    writeFileSync(key, readFileSync(key, 'utf8').replace('\n\n-- >>>', '\n-- >>>') + 'after\n')
    await script('uninstall.sh')
    assert.equal(readFileSync(key, 'utf8'), ORIGINAL + 'after\n')
  })

  test('an upgrade adds the notes key to an older block and keeps the rest of it', async () => {
    const { key, script } = home()
    await script('install.sh')
    const full = readFileSync(key, 'utf8')
    const old = full.replace(/.*Recall notes.*\n/, '').replace('"SUPER + N"', '"SUPER + F12"')
    assert.notEqual(old, full)
    writeFileSync(key, old)
    assert.notEqual((await script('install.sh', [], { BROKEN: '1' })).code, 0)
    assert.equal(readFileSync(key, 'utf8'), old)
    assert.equal((await script('install.sh')).code, 0)
    assert.equal(readFileSync(key, 'utf8'), full.replace('"SUPER + N"', '"SUPER + F12"'))
    assert.equal((await script('uninstall.sh')).code, 0)
    assert.equal(readFileSync(key, 'utf8'), ORIGINAL)
  })

  test('a key that is already used is never taken', async () => {
    for (const modmask of [64, 72]) {
      const { script, snapshot } = home()
      const before = snapshot()
      const result = await script('install.sh', [], { TAKEN: JSON.stringify([{ modmask, key: 'N', description: 'Mine' }]) })
      assert.notEqual(result.code, 0)
      assert.match(result.err, /already used for: Mine/)
      assert.deepEqual(snapshot(), before)
    }
  })

  for (let step = 1; step <= 7; step++) {
    test(`stopping at move ${step} puts everything back`, async () => {
      const { source, script, snapshot } = home()
      const empty = snapshot()
      if (step <= 3) {
        assert.notEqual((await script('install.sh', [], { FAIL_MOVE: step })).code, 0)
        assert.deepEqual(snapshot(), empty, 'first install')
      }
      assert.equal((await script('install.sh')).code, 0)
      const good = snapshot()
      writeFileSync(join(source, 'helper/new.txt'), 'new')
      const upgrade = await script('install.sh', [], { FAIL_MOVE: step })
      if (step <= 6) {
        assert.notEqual(upgrade.code, 0)
        assert.deepEqual(snapshot(), good, 'upgrade')
      } else {
        assert.equal(upgrade.code, 0, 'an upgrade makes six moves, all tested above')
      }
    })
  }

  test('a refused key or an overlay that never loads puts everything back', async () => {
    for (const env of [{ NO_KEY: '1' }, { BROKEN: '1' }]) {
      const { script, snapshot } = home()
      const before = snapshot()
      assert.notEqual((await script('install.sh', [], env)).code, 0)
      assert.deepEqual(snapshot(), before)
    }
  })

  test("another program's files are never replaced or removed", async () => {
    for (const path of ['.local/bin/recall', '.local/lib/recall/cli.mjs', '.config/omarchy/plugins/io.github.j3ffjessie.recall/Other.qml']) {
      const { dir, script, snapshot } = home()
      mkdirSync(join(dir, path, '..'), { recursive: true })
      writeFileSync(join(dir, path), 'something else')
      const before = snapshot()
      assert.notEqual((await script('install.sh')).code, 0)
      await script('uninstall.sh')
      assert.deepEqual(snapshot(), before)
    }
  })

  test('every entry point is in the build folder', async () => {
    const { dir, script } = home()
    assert.equal((await script('install.sh')).code, 0)
    const plugin = join(dir, '.config/omarchy/plugins/io.github.j3ffjessie.recall')
    const { entryPoints } = JSON.parse(readFileSync(join(plugin, 'manifest.json'), 'utf8'))
    assert.deepEqual(Object.keys(entryPoints).sort(), ['barWidget', 'overlay'])
    for (const path of Object.values(entryPoints)) {
      assert.match(path, /^\d+\//)
      assert.ok(statSync(join(plugin, path)).isFile())
    }
  })

  test('links and files at guessable staging paths are never written to', async () => {
    const { dir, script } = home()
    const outside = join(dir, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'file'), 'mine')
    for (const path of ['.local/lib', '.local/bin']) mkdirSync(join(dir, path), { recursive: true })
    symlinkSync(outside, join(dir, '.local/lib/recall.new'))
    symlinkSync(join(outside, 'file'), join(dir, '.local/bin/recall.new'))
    symlinkSync(outside, join(dir, '.config/omarchy/plugins/.io.github.j3ffjessie.recall.staging'))
    assert.equal((await script('install.sh')).code, 0)
    assert.deepEqual(readdirSync(outside), ['file'])
    assert.equal(readFileSync(join(outside, 'file'), 'utf8'), 'mine')
    assert.ok(lstatSync(join(dir, '.local/bin/recall.new')).isSymbolicLink())
    // Its own staging folders are gone.
    assert.deepEqual(readdirSync(join(dir, '.local/lib')).sort(), ['recall', 'recall.new'])
    assert.deepEqual(readdirSync(join(dir, '.local/bin')).sort(), ['recall', 'recall.new'])
  })

  test('a link where the previous version would go stops the install', async () => {
    const { dir, script } = home()
    mkdirSync(join(dir, '.local/lib'), { recursive: true })
    symlinkSync(join(dir, 'missing'), join(dir, '.local/lib/recall.previous'))
    const list = () => readdirSync(join(dir, '.local/lib'))
    assert.match((await script('install.sh')).err, /An earlier install was interrupted/)
    assert.deepEqual(list(), ['recall.previous'])
  })

  test('only one install or uninstall runs at a time', async () => {
    const { dir, script, snapshot } = home()
    assert.equal((await script('install.sh')).code, 0)
    const before = snapshot()
    const holder = spawn('flock', [join(dir, '.config/omarchy/plugins'), 'sh', '-c', 'echo held; read -r _'])
    try {
      await once(holder.stdout, 'data')
      for (const name of ['install.sh', 'uninstall.sh']) {
        const result = await script(name)
        assert.equal(result.code, 1)
        assert.match(result.err, /another install or uninstall is running/)
        assert.deepEqual(snapshot(), before)
      }
    } finally {
      holder.stdin.end()
      await once(holder, 'close')
    }
    assert.equal((await script('install.sh')).code, 0)
  })

  test('a clone made by omarchy plugin add is refused and left alone', async () => {
    const { dir, script, snapshot } = home()
    mkdirSync(join(dir, '.config/omarchy/plugins/io.github.j3ffjessie.recall/.git'), { recursive: true })
    writeFileSync(join(dir, '.config/omarchy/plugins/io.github.j3ffjessie.recall/Capture.qml'), 'clone')
    const before = snapshot()
    const result = await script('install.sh')
    assert.notEqual(result.code, 0)
    assert.match(result.err, /omarchy plugin remove io\.github\.j3ffjessie\.recall/)
    await script('uninstall.sh')
    assert.deepEqual(snapshot(), before)
  })

  test('the command runs from a clone, directly and through a link', async () => {
    const { dir, source } = home()
    const env = { HOME: dir, XDG_DATA_HOME: '', RECALL_DB: '' }
    const link = join(dir, 'linked')
    symlinkSync(join(source, 'bin/recall'), link)
    assert.equal((await run(join(source, 'bin/recall'), ['add', 'from a clone'], { env })).code, 0)
    assert.match((await run(link, ['list'], { env })).out, /from a clone/)
    assert.ok(statSync(join(dir, '.local/share/recall/recall.db')).isFile())
  })

  test('declining --purge removes nothing', async () => {
    const { script, snapshot, dir } = home()
    await script('install.sh')
    mkdirSync(join(dir, '.local/share/recall'), { recursive: true })
    const before = snapshot()
    assert.notEqual((await script('uninstall.sh', ['--purge'])).code, 0)
    const { ['.local/share/recall/recall.db']: database, ...after } = snapshot()
    assert.deepEqual(after, before)
  })
})
