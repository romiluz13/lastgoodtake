// How much is kept when an app writes into the project by itself. No test here opens a browser.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { cardsOf, waitAfter } from '../src/cards.js'
import { openSession } from '../src/session.js'
import { frames, project, quiet, until } from './sheet-helpers.js'
import { git } from './store-helpers.js'

async function open(t, app, options = {}) {
  const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome: null, ...options })
  t.after(() => session.close())
  await until('the first frame', () => frames(session).length)
  // macOS tells nothing about changes in the first moments of watching.
  await wait(1000)
  return session
}

// Changes one file until `count` frames exist, as an agent does.
async function edits(app, session, count) {
  for (let i = frames(session).length; i < count; i += 1) {
    app.write({ 'index.html': `edit ${i}` })
    // On a busy computer the first change can still be missed, so it is written again.
    const again = setTimeout(() => app.write({ 'index.html': `edit ${i}` }), 12_000)
    await until(`frame ${i + 1}`, () => frames(session).length === i + 1)
    clearTimeout(again)
  }
}

// Whether some frame holds index.html with these words.
const holds = (session, words) =>
  frames(session).some(({ tree }) => git(session.dir, '--git-dir=repo.git', 'show', `${tree}:index.html`).toString() === words)

const isSaved = async (session) => {
  const { write, remove } = await session.plan(frames(session).at(-1).id)
  return !write.length && !remove.length
}

describe('how much is kept', { concurrency: 16 }, () => {
  test('an app that rewrites a file gets frames further and further apart, and the file is named', async (t) => {
    const app = project({ 'index.html': 'one', 'db.json': '0' })
    const session = await open(t, app)
    for (const end = Date.now() + 33_000; Date.now() < end;) {
      app.write({ 'db.json': String(Date.now()) })
      await wait(400)
    }
    const count = frames(session).length
    assert.ok(count >= 9 && count <= 13, `${count} frames`)
    assert.match(session.state().notice, /db\.json.*\.gitignore/)
    assert.equal(session.state().cards.length, 2)
    await until('the latest state', () => isSaved(session), 40_000)
  })

  test('a new prompt ends the wait, and what was waiting stays with the old one', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app)
    app.prompt('Make it pop.')
    await edits(app, session, 12)
    app.write({ 'index.html': 'the last of it' })
    await wait(1000)
    assert.equal(frames(session).length, 12, 'it waits')
    app.prompt('Bigger logo.')
    await until('what was waiting', () => frames(session).length === 13, 5000)
    app.write({ 'index.html': 'logo' })
    await until('the new card', () => session.state().cards.length === 3, 2000)
    assert.deepEqual(session.state().cards.map((card) => [card.prompt, card.frames.length]), [[null, 1], ['Make it pop.', 12], ['Bigger logo.', 1]])
    assert.equal(session.state().notice.includes('.gitignore'), false)
  })

  test('a finished state is saved after ten quiet seconds, so more work does not replace it', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app)
    await edits(app, session, 13)
    app.write({ 'index.html': 'finished' })
    await until('the words', () => session.state().behind, 3000)
    await wait(12_000)
    assert.equal(session.state().behind, false)
    app.write({ 'index.html': 'more' })
    await until('the wait', () => session.state().behind, 3000)
    assert.equal(holds(session, 'finished'), true)
  })

  test('a new prompt that writes at once does not replace a finished state', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app)
    app.prompt('Make it pop.')
    await edits(app, session, 13)
    app.write({ 'index.html': 'finished' })
    await wait(12_000)
    app.prompt('Bigger logo.')
    await wait(200)
    app.write({ 'index.html': 'logo' })
    await until('the new card', () => session.state().cards.length === 3, 5000)
    assert.equal(holds(session, 'finished'), true)
    assert.deepEqual(session.state().cards.map((card) => card.prompt), [null, 'Make it pop.', 'Bigger logo.'])
  })

  test('closing saves the state that waits', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome: null })
    await until('the first frame', () => frames(session).length)
    await wait(1000)
    await edits(app, session, 12)
    app.write({ 'index.html': 'finished' })
    await until('the wait', () => session.state().behind, 3000)
    await session.close()
    app.write({ 'index.html': 'changed while it was closed' })
    assert.equal(holds(await open(t, app), 'finished'), true)
  })

  test('closing right after a change saves it too', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 5000, chrome: null })
    await until('the first frame', () => frames(session).length)
    await wait(1000)
    app.write({ 'index.html': 'finished' })
    await wait(600)
    assert.equal(frames(session).length, 1)
    await session.close()
    assert.equal(holds(session, 'finished'), true)
  })

  test('another file ends the wait, and work on many files never waits', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app)
    await edits(app, session, 12)
    app.write({ 'index.html': 'waits' })
    await until('the wait', () => session.state().behind, 9000)
    app.write({ 'style.css': 'b{}' })
    await until('a frame', () => frames(session).length === 13, 9000)

    app.prompt('Four parts.')
    for (let i = 14; i < 30; i += 1) {
      app.write({ [`part-${i % 4}.css`]: String(i) })
      await until(`frame ${i}`, () => frames(session).length === i, 9000)
    }
  })

  test('beside an app that keeps writing, a finished state does not wait', async (t) => {
    const app = project({ 'index.html': 'one', 'db.json': '0' })
    const session = await open(t, app)
    const write = setInterval(() => app.write({ 'db.json': String(Date.now()) }), 600)
    t.after(() => clearInterval(write))
    // From twelve frames on, a wait takes 32 s. A busy computer needs some seconds to save, but never that long.
    await until('a long wait', () => frames(session).length > 11 && session.state().behind, 90_000)
    for (const words of ['a start', 'finished', 'more']) {
      app.write({ 'index.html': words })
      await until(words, () => holds(session, words), 20_000)
      await wait(1500)
    }
    const count = frames(session).length
    await wait(6000)
    assert.ok(frames(session).length - count < 3, 'the app alone still waits')
  })

  test('an app that rewrites five files is slowed down too, and three of them are named', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app)
    const names = ['a.json', 'b.json', 'c.json', 'd.json', 'e.json']
    const write = setInterval(() => app.write(Object.fromEntries(names.map((name) => [name, String(Date.now())]))), 700)
    t.after(() => clearInterval(write))
    await until('the notice', () => session.state().notice.includes('again and again'), 60_000)
    assert.match(session.state().notice, /a\.json, b\.json, c\.json and 2 more change again and again/)
    await until('a wait', () => session.state().behind, 5000)
    const count = frames(session).length
    await wait(6000)
    assert.ok(frames(session).length - count < 3, `${frames(session).length - count} frames in 6 s`)
  })

  test('hand edits get no advice about .gitignore', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app)
    for (const [index, pause] of [900, 2500, 600, 1700, 3200, 800, 2100, 1300, 3900, 700, 4400, 1500, 2800].entries()) {
      app.write({ [index % 2 ? 'index.html' : 'style.css']: `edit ${index}` })
      await wait(pause)
    }
    await wait(3000)
    assert.ok(frames(session).length > 9)
    assert.equal(session.state().notice.includes('.gitignore'), false)
  })

  test('a file that a person edits beside a busy app is not blamed', async (t) => {
    const app = project({ 'index.html': 'one', 'db.json': '0' })
    const session = await open(t, app)
    // A busy computer makes the rhythm uneven, and then the notice comes later.
    for (const [end, start] = [Date.now() + 45_000, Date.now()]; Date.now() < end;) {
      if (Date.now() - start > 20_000 && session.state().notice.includes('changes again')) break
      app.write({ 'db.json': String(Date.now()) })
      if (Date.now() - start > 14_000) app.write({ 'index.html': 'by hand' })
      await wait(400)
    }
    await until('the hand edit', () => holds(session, 'by hand'))
    assert.match(session.state().notice, /db\.json changes again/)
    assert.equal(session.state().notice.includes('index.html'), false)
  })

  test('two files edited in turn, however steadily, get no advice', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app)
    for (let i = 0; i < 24; i += 1) {
      app.write({ [i % 2 ? 'index.html' : 'style.css']: `edit ${i}` })
      await wait(800)
    }
    assert.ok(frames(session).length > 9)
    assert.equal(session.state().notice.includes('.gitignore'), false)
  })

  test('a file that Git tracks is named, without advice about .gitignore', async (t) => {
    const app = project({ 'index.html': 'one', 'data/db.json': '0' })
    git(app.root, 'init', '-q')
    git(app.root, 'add', '.')
    const session = await open(t, app)
    for (const end = Date.now() + 40_000; Date.now() < end && !session.state().notice.includes('again and again');) {
      app.write({ 'data/db.json': String(Date.now()) })
      await wait(600)
    }
    assert.match(session.state().notice, /data\/db\.json changes again and again/)
    assert.equal(session.state().notice.includes('.gitignore'), false)
  })

  test('a project that passes the limit in one frame is told that', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app, { most: 1 })
    app.write({ 'index.html': 'two' })
    await until('the words', () => /first frame alone/.test(session.state().error), 5000)
    assert.equal(session.state().error.includes('lastgoodtake forget'), false)
    assert.equal(session.state().behind, true)
  })

  test('at the limit no new frame is saved, it says so, and going back still works', async (t) => {
    const app = project({ 'index.html': 'one' })
    const first = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome: null })
    await until('the first frame', () => frames(first).length)
    await wait(1000)
    app.write({ 'more.css': 'b{}' })
    await until('the second frame', () => frames(first).length === 2)
    await first.close()
    const session = await open(t, app, { most: 1 })
    app.write({ 'index.html': 'two' })
    await until('the words', () => /stopped saving new frames/.test(session.state().error))
    await quiet()
    assert.equal(frames(session).length, 2)
    await session.goBack(1, (await session.plan(1)).digest)
    assert.equal(app.read('index.html'), 'one')
    const { before } = session.state().result
    await quiet()
    await session.goBack(before, (await session.plan(before)).digest)
    assert.equal(app.read('index.html'), 'two')
  })
})

test('frames that had to wait stay in one card', () => {
  let at = Date.now()
  const frame = (id, gap) => ({ id, at: new Date(at += gap).toISOString(), tree: String(id), page: '/', promptId: null, prompt: null, back: null, shot: false, state: 'nopicture' })
  const all = [frame(1, 0)]
  for (let id = 2; id < 40; id += 1) all.push(frame(id, waitAfter(id - 2) + 1500))
  assert.deepEqual(cardsOf(all).map((card) => card.frames.length), [1, 38])
  assert.equal(waitAfter(7), 0)
  assert.equal(waitAfter(30), 120_000)
})

test('closing does not wait for a save that takes long', async (t) => {
  const app = project({ 'index.html': 'one' })
  const folder = path.join(path.dirname(app.root), 'slow')
  const slow = path.join(folder, 'now')
  const before = process.env.PATH
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder, 'git'), `#!/bin/sh\nPATH='${before}'\n[ -e '${slow}' ] && sleep 8\nexec git "$@"\n`, { mode: 0o755 })
  process.env.PATH = `${folder}:${before}`
  t.after(() => { process.env.PATH = before })
  const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome: null })
  await until('the first frame', () => frames(session).length)
  await wait(1000)
  await edits(app, session, 12)
  app.write({ 'index.html': 'finished' })
  await until('the wait', () => session.state().behind, 3000)
  fs.writeFileSync(slow, '')
  const start = Date.now()
  assert.equal(await session.close(), false)
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`)
})

// macOS does not report every change on a busy computer. Here it reports none.
function deafen(t) {
  t.mock.method(fs, 'watch', () => Object.assign(new EventEmitter(), { close() {} }))
}

test('a change that the computer never reported is found by a look, which is not seen on the sheet', async (t) => {
  deafen(t)
  const app = project({ 'index.html': 'one' })
  const session = await open(t, app, { lookEvery: 200 })
  const seen = new Set()
  t.after(session.subscribe(() => seen.add(session.state().status)))
  await wait(2000)
  assert.deepEqual([...seen], [], 'looking tells nobody anything')
  app.write({ '.DS_Store': 'x' })
  await wait(1000)
  assert.equal(frames(session).length, 1, 'what the watcher leaves out is no change')
  app.prompt('Make it pop.')
  app.write({ 'index.html': 'two' })
  await until('its card', () => session.state().cards.length === 2, 3000)
  assert.equal(session.state().cards[1].prompt, 'Make it pop.')
})

test('what a look finds has no rhythm, and blames no app', async (t) => {
  deafen(t)
  const app = project({ 'index.html': 'one', 'db.json': '0' })
  const session = await open(t, app, { lookEvery: 50 })
  for (const end = Date.now() + 20_000; Date.now() < end;) {
    app.write({ 'db.json': String(Date.now()) })
    await wait(700)
  }
  assert.ok(frames(session).length > 9, `${frames(session).length} frames`)
  assert.equal(session.state().notice.includes('.gitignore'), false)
})

test('looking stops when Last Good Take closes', async (t) => {
  deafen(t)
  const app = project({ 'index.html': 'one' })
  const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome: null, lookEvery: 100 })
  await until('the first frame', () => frames(session).length)
  await wait(300)
  await session.close()
  app.write({ 'index.html': 'two' })
  await wait(1000)
  assert.equal(frames(session).length, 1)
})
