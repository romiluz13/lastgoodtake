import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { serveSheet, shareAddress } from '../src/server.js'
import { page, project, quiet, settled, start, until } from './sheet-helpers.js'

const BIN = new URL('../bin/lastgoodtake.js', import.meta.url).pathname

/** The command as an agent runs it: beside the person's own, with no terminal to type yes in. */
function agent(app) {
  const beside = path.dirname(app.root)
  const env = { ...process.env, LASTGOODTAKE_HOME: app.home, CLAUDE_CONFIG_DIR: app.homes[0], CODEX_HOME: app.homes[0], TMPDIR: beside }
  const run = (...args) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: app.root, env, stdio: ['ignore', 'pipe', 'pipe'] })
    const said = { out: '', err: '', code: null }
    child.stdout.on('data', (chunk) => { said.out += chunk })
    child.stderr.on('data', (chunk) => { said.err += chunk })
    child.on('close', (code, signal) => { said.code = code ?? signal })
    return Object.assign(said, { child })
  }
  const finished = async (...args) => {
    const said = run(...args)
    await until(`lastgoodtake ${args.join(' ')}`, () => said.code !== null, 60_000).finally(() => said.child.kill('SIGKILL'))
    return said
  }
  return {
    lastgoodtake: finished,
    async json(...args) {
      const { code, out, err } = await finished(...args, '--json')
      assert.equal(err, '')
      return { code, ...JSON.parse(out) }
    },
    /** `lastgoodtake` itself, left running until the test ends. */
    async session(t) {
      const said = run('--no-open')
      const ended = (signal) => {
        said.child.kill(signal)
        return until('lastgoodtake to end', () => said.code !== null, 30_000)
      }
      t.after(() => said.code === null && ended('SIGTERM').catch(() => said.child.kill('SIGKILL')))
      const [, url] = await until('the contact sheet', () => {
        if (said.code !== null) throw new Error(`lastgoodtake ended with ${said.code}:\n${said.out}${said.err}`)
        return said.out.match(/Contact sheet: (\S+)[^]*Press Ctrl\+C/)
      }, 60_000)
      return { url, ended }
    },
  }
}

test('beside a running session, an agent finds a frame by its picture and goes back to it', { timeout: 180_000 }, async (t) => {
  const app = project()
  const { lastgoodtake, json, session } = agent(app)
  const pictured = (count) => until(`${count} pictures`, async () => {
    const { frames } = await json('frames')
    return frames.filter((frame) => frame.picture).length >= count && frames
  }, 60_000)
  const { url } = await session(t)
  await pictured(1)
  app.prompt('Make it pop.')
  app.write({ 'index.html': page('Pop!', 'gold') })
  const frames = await pictured(2)
  assert.deepEqual(frames.map(({ id, prompt, state }) => [id, prompt, state]), [[1, null, 'ok'], [2, 'Make it pop.', 'ok']])
  const pictures = frames.map(({ picture }) => fs.readFileSync(picture))
  assert.deepEqual(pictures.map((bytes) => bytes.toString('latin1', 8, 12)), ['WEBP', 'WEBP'])
  assert.notDeepEqual(pictures[0], pictures[1])

  await quiet()
  const plan = await json('back', '1')
  assert.deepEqual([plan.code, plan.frame, plan.picture, plan.write, plan.remove, plan.refused], [0, 1, frames[0].picture, ['index.html'], [], null])
  assert.equal(app.read('index.html'), page('Pop!', 'gold'), 'a plan changes nothing')

  const done = await json('back', '1', '--confirm', plan.digest)
  assert.equal(app.read('index.html'), page('First'))
  assert.deepEqual([done.code, done.frame, done.dependencies], [0, 1, false])
  assert.match(done.next.join('\n'), /read them again before editing/i)

  const sheet = await (await fetch(`${url}state`)).json()
  assert.deepEqual([sheet.result.kind, sheet.result.frame, sheet.result.before], ['back', 1, done.before])

  const words = await lastgoodtake('back', String(done.before))
  assert.match(words.out, new RegExp(`return to frame ${done.before}:\\n  index\\.html[^]*lastgoodtake back ${done.before} --confirm \\w+`))
  const again = await lastgoodtake('back', String(done.before), '--confirm', words.out.match(/--confirm (\w+)/)[1])
  assert.match(again.out, /read them again before editing/i)
  assert.equal(app.read('index.html'), page('Pop!', 'gold'))
  assert.match((await lastgoodtake('frames')).out, /went back to 1[^]*went back to/)
})

/** A session in this process, without Chrome, that the command can reach. */
async function reachable(t, app) {
  const session = await start(t, app, { chrome: null })
  const sheet = await serveSheet(session)
  t.after(() => sheet.close())
  shareAddress(session, sheet.url)
  return session
}

async function twoFrames(t) {
  const app = project()
  const session = await reachable(t, app)
  await settled(session, 1)
  app.write({ 'index.html': page('Pop!') })
  await settled(session, 2)
  return { app, ...agent(app) }
}

test('an agent is refused by the same rules as the contact sheet', { timeout: 120_000 }, async (t) => {
  const { app, lastgoodtake, json } = await twoFrames(t)
  const early = await json('back', '1')
  assert.deepEqual([early.code, early.refused?.code], [1, 'busy'])
  const forced = await json('back', '1', '--confirm', early.digest)
  assert.deepEqual([forced.code, forced.error.code], [1, 'busy'], 'having a plan does not get round it')

  await quiet()
  const shown = await json('back', '1')
  assert.equal(shown.refused, null, 'the agent that asks is not in its own way once it has stopped writing')
  app.write({ 'index.html': page('Newer') })
  await quiet()
  const stale = await json('back', '1', '--confirm', shown.digest)
  assert.deepEqual([stale.code, stale.error.code], [1, 'changed'])
  const words = await lastgoodtake('back', '1', '--confirm', shown.digest)
  assert.deepEqual([words.code, words.out], [1, ''])
  assert.match(words.err, /Files changed since this list was made/)
  assert.equal(app.read('index.html'), page('Newer'))
  assert.deepEqual([(await json('back', '9')).error, (await json('back', 'x')).error.code], [{ code: 'no-frame', message: 'There is no frame 9.' }, 'usage'])
})

// Every file under a folder that holds these words.
const holding = (folder, words) => fs.readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name))
  .filter((file) => fs.readFileSync(file).includes(words))

test('the way to a session is private, and goes when the session ends or crashes', { timeout: 180_000 }, async (t) => {
  const app = project()
  const { lastgoodtake, json, session } = agent(app)
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const { url, ended } = await session(t)
    const address = new URL(url)
    const [file, ...more] = holding(app.home, address.pathname)
    assert.deepEqual([more, fs.statSync(file).mode & 0o777, address.hostname], [[], 0o600, '127.0.0.1'])
    await until('a frame', async () => (await json('frames')).frames.length)
    await ended(signal)
    if (signal === 'SIGTERM') assert.deepEqual(holding(app.home, address.pathname), [])
    // After a crash nobody is there to clear it, so the next command does, and works as with no session.
    assert.match((await lastgoodtake('frames')).out, /^ +1 /)
    assert.deepEqual(holding(app.home, address.pathname), [])
  }
})

test('with no session, --json says the same, and one value also for a mistake', { timeout: 60_000 }, async () => {
  const app = project({ 'index.html': 'one', 'package.json': '{}' })
  const { lastgoodtake, json } = agent(app)
  assert.deepEqual((await json('frames')).frames, [])
  await lastgoodtake('save')
  app.write({ 'index.html': 'two', 'package.json': '{"name":"x"}', 'new\u009b.txt': 'x' })
  await quiet()
  const { out } = await lastgoodtake('back', '1', '--json')
  assert.doesNotMatch(out.trimEnd(), /[\u0000-\u001f\u007f-\u009f]/, 'a file name cannot steer the terminal')
  const plan = JSON.parse(out)
  assert.deepEqual([plan.write, plan.remove, plan.dependencies], [['index.html', 'package.json'], ['new\u009b.txt'], true])
  const done = await json('back', '1', '--confirm', plan.digest)
  assert.equal(app.read('index.html'), 'one')
  assert.deepEqual([done.before, done.next.length], [2, 2])
  assert.match(done.next[0], /npm install/)
  assert.deepEqual((await json('frames')).frames.map(({ id, back, picture }) => [id, back, picture]), [[1, null, null], [2, null, null], [3, 1, null]])
  assert.equal((await json('back', '--finish')).error.code, 'nothing-unfinished')
})

test('an agent can put back or finish what was interrupted, with a session and without', { timeout: 120_000 }, async (t) => {
  const child = new URL('./store-kill-child.js', import.meta.url).pathname
  for (const [flag, expected, beside] of [['--put-back', 'two', true], ['--put-back', 'two', false], ['--finish', 'one', true], ['--finish', 'one', false]]) {
    const app = project({ 'index.html': 'one', 'package.json': '{}' })
    const { lastgoodtake, json } = agent(app)
    await lastgoodtake('save')
    app.write({ 'index.html': 'two', 'package.json': '{"name":"x"}' })
    await new Promise((done) => { spawn(process.execPath, [child, app.root, app.home, 'back', '3']).on('close', done) })
    if (beside) await reachable(t, app)
    const refused = await json('back', '1')
    assert.deepEqual([refused.code, refused.refused.code, refused.next.length], [1, 'unfinished', 2])
    const done = await json('back', flag)
    assert.equal(done.code, 0)
    assert.match(done.next.at(-1), /read them again before editing/i)
    assert.equal(app.read('index.html'), expected)
    const finished = flag === '--finish' ? [1, 2, true, 2] : [undefined, undefined, undefined, 1]
    assert.deepEqual([done.frame, done.before, done.dependencies, done.next.length], finished, `${flag}, session: ${beside}`)
    assert.notEqual((await json('back', '1')).refused?.code, 'unfinished')
  }
})

test('an agent that is kept from the store, or gets no answer, still gets one JSON value', { timeout: 60_000 }, async (t) => {
  const { app, lastgoodtake, json } = await twoFrames(t)
  const [store] = fs.readdirSync(app.home).map((name) => path.join(app.home, name))
  const file = path.join(store, 'sheet.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), url: 'http://127.0.0.1:9/gone/' }))
  assert.equal((await json('back', '1')).error.code, 'no-answer')

  fs.chmodSync(store, 0o500)
  const kept = await lastgoodtake('frames', '--json')
  fs.chmodSync(store, 0o700)
  assert.deepEqual([kept.code, JSON.parse(kept.out).error.code], [1, 'EACCES'])
})
