import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'

export const CLI = new URL('../helper/cli.mjs', import.meta.url).pathname

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'recall-test-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// Runs a command and resolves to { code, out, err }.
export function run(command, args, { input = '', env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, VISUAL: '', ...env } })
    let out = ''
    let err = ''
    child.stdout.setEncoding('utf8').on('data', data => { out += data })
    child.stderr.setEncoding('utf8').on('data', data => { err += data })
    child.on('error', reject)
    child.on('close', code => resolve({ code, out, err }))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

// A recall command bound to its own new database.
export function sandbox() {
  const dir = tempDir()
  const db = join(dir, 'data', 'recall.db')
  const recall = (args, options = {}) =>
    run(process.execPath, [CLI, ...args], { ...options, env: { RECALL_DB: db, ...options.env } })
  recall.json = async (...args) => JSON.parse((await recall([...args, '--json'])).out)
  recall.save = (message, options) => recall(['add', '--json', '-'], { ...options, input: JSON.stringify({ v: 1, ...message }) })
  return { dir, db, recall }
}
