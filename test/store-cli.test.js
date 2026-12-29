import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { git, gitProject, look, tempDir, write } from './store-helpers.js'

const bin = new URL('../bin/lastgoodtake.js', import.meta.url).pathname

function lastgoodtake(root, args, input = '') {
  return new Promise((resolve) => {
    const env = { ...process.env, LASTGOODTAKE_HOME: path.join(path.dirname(root), 'home') }
    const child = spawn(process.execPath, [bin, ...args], { cwd: root, env })
    let out = ''
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (out += chunk))
    child.stdin.end(input)
    child.on('close', (code) => resolve({ code, out }))
  })
}

// The rule against going back while an agent works looks at the last 5 seconds.
function quiet() {
  return new Promise((resolve) => setTimeout(resolve, 5200))
}

test('save, look, go back, and go back again, from the command line', async () => {
  const root = gitProject()
  write(root, { 'index.html': 'one', '.env': 'S', 'dev.db': 'rows' })
  git(root, 'add', 'dev.db')
  const first = look(root)
  const saved = await lastgoodtake(root, ['save'])
  assert.equal(saved.code, 0)
  assert.match(saved.out, /Frame 1 saved/)
  assert.match(saved.out, /dev\.db.*a database.*Git tracks/)

  fs.rmSync(path.join(root, 'index.html'))
  write(root, { 'about.html': 'two' })
  const second = look(root)

  const busy = await lastgoodtake(root, ['back', '1'])
  assert.equal(busy.code, 1)
  assert.match(busy.out, /Your agent is still working/)

  await quiet()
  const shown = await lastgoodtake(root, ['back', '1'])
  assert.equal(shown.code, 0)
  assert.match(shown.out, /return.*index\.html/s)
  assert.match(shown.out, /leave.*about\.html/s)
  assert.deepEqual(look(root), second)

  const [, digest] = shown.out.match(/lastgoodtake back 1 --confirm (\w+)/)
  const done = await lastgoodtake(root, ['back', '1', '--confirm', digest])
  assert.equal(done.code, 0, done.out)
  assert.match(done.out, /lastgoodtake back 2/)
  assert.deepEqual(look(root), first)

  const listed = await lastgoodtake(root, ['frames'])
  assert.deepEqual(listed.out.match(/^ *\d+/gm).map(Number), [1, 2, 3])
  assert.match(listed.out, /went back to 1/)

  const again = await lastgoodtake(root, ['back', '2'])
  await lastgoodtake(root, ['back', '2', '--confirm', again.out.match(/--confirm (\w+)/)[1]])
  assert.deepEqual(look(root), second)
})

test('forget asks for a typed yes', async () => {
  const root = tempDir()
  write(root, { 'a.js': 'a' })
  await lastgoodtake(root, ['save'])
  const no = await lastgoodtake(root, ['forget'], 'y\n')
  assert.match(no.out, /Nothing was deleted/)
  assert.match((await lastgoodtake(root, ['frames'])).out, /1/)
  const yes = await lastgoodtake(root, ['forget'], 'yes\n')
  assert.equal(yes.code, 0)
  assert.match((await lastgoodtake(root, ['frames'])).out, /No frames yet/)
  assert.deepEqual(look(root), { 'a.js': 'a' })
})

test('an interrupted going back is explained, and can be put back or finished', async () => {
  for (const [flag, expected] of [['--put-back', { 'a.js': '2' }], ['--finish', { 'a.js': '1' }]]) {
    const root = tempDir()
    write(root, { 'a.js': '1' })
    await lastgoodtake(root, ['save'])
    write(root, { 'a.js': '2' })
    const script = new URL('./store-kill-child.js', import.meta.url).pathname
    await new Promise((resolve) => {
      spawn(process.execPath, [script, root, path.join(path.dirname(root), 'home'), 'back', '3']).on('close', resolve)
    })
    const save = await lastgoodtake(root, ['save'])
    assert.equal(save.code, 1)
    assert.match(save.out, /stopped halfway.*Nothing was lost.*lastgoodtake back --finish.*lastgoodtake back --put-back/s)
    assert.equal((await lastgoodtake(root, ['back', flag])).code, 0)
    assert.deepEqual(look(root), expected)
  }
})

test('mistakes get a plain sentence and a failing exit code', async () => {
  const root = tempDir()
  for (const [args, message] of [
    [['back', '9'], /There is no frame 9/],
    [['back', 'x'], /number of a frame/],
    [['dance'], /lastgoodtake save/],
    [['back', '--finish'], /nothing to finish/i],
  ]) {
    const { code, out } = await lastgoodtake(root, args)
    assert.equal(code, 1)
    assert.match(out, message)
    assert.doesNotMatch(out, /at .*\.js:\d+/)
  }
})
