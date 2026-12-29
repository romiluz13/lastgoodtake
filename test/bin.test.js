// What the command says when something is wrong. No test here opens a browser.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { openStore } from '../src/store.js'
import { tempDir, write } from './store-helpers.js'

const BIN = new URL('../bin/lastgoodtake.js', import.meta.url).pathname

function lastgoodtake(root, home, args) {
  const env = { ...process.env, LASTGOODTAKE_HOME: home }
  for (const name of Object.keys(env)) if (name.startsWith('npm_') || name === 'LASTGOODTAKE_ROOT') delete env[name]
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    for (const from of [child.stdout, child.stderr]) from.on('data', (chunk) => { out += chunk })
    child.on('close', (code) => resolve({ code, out }))
  })
}

test('when its folder cannot be used it says so, and the dev server goes on', async () => {
  const root = tempDir()
  write(root, { 'index.html': 'one' })
  const file = path.join(path.dirname(root), 'a-file')
  fs.writeFileSync(file, '')
  const home = path.join(file, 'home')

  const server = 'setTimeout(() => { console.log("still serving"); process.exit(7) }, 2500)'
  const beside = await lastgoodtake(root, home, ['--no-open', process.execPath, '-e', server])
  assert.match(beside.out, /Last Good Take cannot use its folder.*ENOTDIR/)
  assert.match(beside.out, /No frames are saved\. Your command goes on without Last Good Take\..*still serving/s)
  assert.equal(beside.code, 7)

  for (const args of [['--no-open'], ['save']]) {
    const alone = await lastgoodtake(root, home, args)
    assert.match(alone.out, /Last Good Take cannot use its folder.*ENOTDIR/)
    assert.equal(alone.code, 1)
    assert.doesNotMatch(alone.out, /\n +at /, 'no stack trace')
  }
  assert.doesNotMatch(beside.out, /\n +at /, 'no stack trace')
})

test('a file name cannot steer the terminal through a refusal', async () => {
  const root = tempDir()
  const home = path.join(path.dirname(root), 'home')
  write(root, { a: '1' })
  const store = await openStore(root, { home })
  await store.save()
  await store.close()
  fs.rmSync(path.join(root, 'a'))
  write(root, { 'a/\u001b]0;taken\u0007.db': 'rows' })
  const { code, out } = await lastgoodtake(root, home, ['back', '1'])
  assert.equal(code, 1)
  assert.match(out, /]0;taken.*is in the way/)
  assert.doesNotMatch(out, /[\u001b\u0007]/)
})

test('a mistake still gets its help on lines of their own', async () => {
  const root = tempDir()
  const { code, out } = await lastgoodtake(root, path.join(path.dirname(root), 'home'), ['--wrong'])
  assert.equal(code, 1)
  assert.ok(out.split('\n').length > 10)
})
