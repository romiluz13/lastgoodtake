// When pictures are taken, tried again and given up. A stand-in plays Chrome, so nothing here opens a browser.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { describe, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { openSession } from '../src/session.js'
import { frames, project, quiet, until } from './sheet-helpers.js'

const CHROME = fileURLToPath(new URL('./fixtures/stand-in-chrome.mjs', import.meta.url))

async function open(t, app, options = {}) {
  const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome: CHROME, ...options })
  t.after(() => session.close())
  return session
}

// Serves index.html. `on` hears of every visit; what it returns is the answer instead.
async function site(t, app, on = () => {}, port = 0) {
  const visits = []
  const server = http.createServer(async (request, response) => {
    visits.push({ url: request.url, pid: Number(request.headers['x-pid']), flags: request.headers['x-flags']?.split(' ') })
    const other = await on(request.url, visits.length)
    if (other) return response.writeHead(302, { location: other }).end()
    response.end(fs.readFileSync(`${app.root}/index.html`))
  })
  await new Promise((done) => server.listen(port, '127.0.0.1', done))
  t.after(() => { server.closeAllConnections(); server.close() })
  return { visits, url: `http://127.0.0.1:${server.address().port}/` }
}

const newest = (session) => frames(session).reduce((last, frame) => (frame.id > last.id ? frame : last), { id: 0 })
const shotOf = (session, id) => fs.readFileSync(session.shotPath(id), 'utf8')

describe('pictures', { concurrency: 5 }, () => {
  test('an app that writes after every visit is photographed a few times, and then left alone', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url, visits } = await site(t, app, (_, visit) => { setTimeout(() => app.write({ 'log.txt': String(visit) }), 2300) })
    const session = await open(t, app)
    session.setUrl(url)
    await until('the end of it', () => /stopped taking pictures/.test(session.state().notice), 60000)
    const seen = visits.length
    assert.ok(seen <= 8, `${seen} visits`)
    await wait(10_500)
    assert.equal(visits.length, seen, 'no visit after the notice')
    assert.ok(frames(session).length <= 9, `${frames(session).length} frames`)

    app.write({ 'index.html': 'two' })
    await until('a picture of what a person changed', () => frames(session).some((frame) => frame.shot && shotOf(session, frame.id) === 'two'))
  })

  test('the same holds for an app that writes twice after every visit', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url, visits } = await site(t, app, (_, visit) => {
      for (const later of [2000, 5000]) setTimeout(() => app.write({ 'log.txt': `${visit} ${later}` }), later)
    })
    const session = await open(t, app)
    session.setUrl(url)
    await until('the end of it', () => /stopped taking pictures/.test(session.state().notice), 60000)
    assert.ok(visits.length <= 8, `${visits.length} visits`)
  })

  test('the same holds when the dev server was not there at first', async (t) => {
    const app = project({ 'index.html': 'one' })
    const held = http.createServer()
    await new Promise((done) => held.listen(0, '127.0.0.1', done))
    const { port } = held.address()
    await new Promise((done) => held.close(done))
    const session = await open(t, app)
    session.setUrl(`http://127.0.0.1:${port}/`)
    await until('a miss', () => frames(session)[0]?.state === 'broken')
    const { visits } = await site(t, app, (_, visit) => { app.write({ 'log.txt': String(visit) }) }, port)
    await until('the end of it', () => /stopped taking pictures/.test(session.state().notice), 60000)
    assert.ok(visits.length <= 9, `${visits.length} visits`)
  })

  test('a new page is photographed at once, also while Last Good Take waits because of another', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url } = await site(t, app, (address, visit) => { if (address === '/') app.write({ 'log.txt': String(visit) }) })
    const session = await open(t, app, { quiet: 600 })
    session.setUrl(url)
    await until('the notice', () => session.state().notice, 40000)
    await session.setPage('/pricing')
    await until('its picture', () => frames(session).some((frame) => frame.page === '/pricing' && frame.shot), 3500)
    assert.equal(session.state().notice, null)
  })

  test('a file dated in the future neither stops the pictures nor blames the app', async (t) => {
    const app = project({ 'index.html': 'one', 'logo.svg': '<svg/>' })
    const later = new Date(Date.now() + 8 * 3600_000)
    fs.utimesSync(`${app.root}/logo.svg`, later, later)
    const { url } = await site(t, app)
    const session = await open(t, app)
    session.setUrl(url)
    await until('a picture', () => frames(session)[0]?.shot, 8000)
    app.write({ 'index.html': 'two' })
    await until('the next picture', () => frames(session)[1]?.shot, 8000)
    assert.equal(session.state().notice, null)
  })

  test('with a file dated in the future, an app that writes after every visit is still left alone', async (t) => {
    const app = project({ 'index.html': 'one', 'logo.svg': '<svg/>' })
    const later = new Date(Date.now() + 8 * 3600_000)
    fs.utimesSync(`${app.root}/logo.svg`, later, later)
    const { url, visits } = await site(t, app, (_, visit) => { setTimeout(() => app.write({ 'log.txt': String(visit) }), 2300) })
    const session = await open(t, app)
    session.setUrl(url)
    await until('the end of it', () => /stopped taking pictures/.test(session.state().notice), 60000)
    assert.ok(visits.length <= 8, `${visits.length} visits`)
  })

  test('one missing picture file takes nothing else away', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url } = await site(t, app)
    const first = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome: CHROME })
    first.setUrl(url)
    for (const [index, words] of ['one', 'two', 'three'].entries()) {
      app.write({ 'index.html': words })
      await until(`picture ${index + 1}`, () => frames(first)[index]?.shot)
    }
    fs.rmSync(first.shotPath(2))
    fs.rmSync(first.shotPath(3))
    await first.close()
    const session = await open(t, app)
    session.setUrl(url)
    assert.deepEqual(session.state().cards.map((card) => card.same), [false, false])
    await wait(1000)
    app.write({ 'index.html': 'four' })
    await until('a new picture', () => frames(session)[3]?.shot)
    assert.deepEqual([session.state().error, frames(session)[3].state], [null, 'ok'])
    await quiet()
    await session.goBack(2, (await session.plan(2)).digest)
    await until('an end to the comparing', () => newest(session).shot && session.state().result.looks !== 'pending')
    assert.deepEqual([session.state().result.looks, session.state().error], [null, null])
  })

  // Without it macOS shows a popup on every start, over whatever the person is doing.
  test('Chrome is started with a keychain of its own', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url, visits } = await site(t, app)
    const session = await open(t, app)
    session.setUrl(url)
    await until('a visit', () => visits.length)
    assert.ok(visits[0].flags.includes('--use-mock-keychain'), visits[0].flags.join(' '))
  })

  test('a film gets a new Chrome when the old one has gone', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url, visits } = await site(t, app)
    const session = await open(t, app)
    session.setUrl(url)
    await until('a picture', () => frames(session)[0]?.shot)
    process.kill(visits[0].pid, 'SIGKILL')
    await wait(300)
    await assert.rejects(session.film({}), /The stand-in makes no films/)
  })

  test('a page that leads elsewhere is not photographed again at every start', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url } = await site(t, app, (address) => (address === '/' ? '/login' : null))
    for (const chrome of [CHROME, CHROME, null]) {
      const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome })
      session.setUrl(url)
      await until('a picture', () => frames(session)[0]?.shot)
      await wait(600)
      assert.deepEqual(frames(session).map((frame) => [frame.id, frame.page]), [[1, '/login']])
      await session.close()
    }
  })

  test('without Chrome another page adds no frame at the start', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url } = await site(t, app)
    const first = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 100, chrome: CHROME })
    first.setUrl(url)
    await until('a picture', () => frames(first)[0]?.shot)
    await first.close()
    const session = await open(t, app, { chrome: null, page: '/pricing' })
    session.setUrl(url)
    await wait(800)
    assert.equal(frames(session).length, 1)
  })

  test('going back has worked, even when a picture on the way is lost', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url } = await site(t, app)
    const session = await open(t, app)
    session.setUrl(url)
    await until('the first picture', () => frames(session)[0]?.shot)
    app.write({ 'index.html': 'two' })
    await until('the second picture', () => frames(session)[1]?.shot)
    session.state()
    await quiet()
    fs.rmSync(session.shotPath(2))
    await session.goBack(1, (await session.plan(1)).digest)
    assert.equal(app.read('index.html'), 'one')
    assert.equal(session.state().result.frame, 1)
  })

  test('waiting for a picture to compare ends when newer files take its place', async (t) => {
    const app = project({ 'index.html': 'one' })
    const { url } = await site(t, app, (address) => (address === '/slow' ? wait(3000) : null))
    const session = await open(t, app)
    session.setUrl(url)
    await until('the first picture', () => frames(session)[0]?.shot)
    app.write({ 'index.html': 'two' })
    await until('the second picture', () => frames(session)[1]?.shot)
    await quiet()
    await session.setPage('/slow')
    await session.goBack(1, (await session.plan(1)).digest)
    assert.equal(session.state().result.looks, 'pending')
    app.write({ 'more.css': 'b{}' })
    await until('the newer files', () => session.state().status === 'watching' && newest(session).shot)
    assert.equal(session.state().result?.looks, null)
  })

  test('without Chrome it never says that it takes a picture', async (t) => {
    const app = project({ 'index.html': 'one' })
    const session = await open(t, app, { chrome: null })
    const seen = new Set()
    t.after(session.subscribe(() => seen.add(session.state().status)))
    await until('the first frame', () => frames(session).length === 1)
    app.write({ 'index.html': 'two' })
    await until('the second', () => frames(session).length === 2)
    await wait(200)
    assert.deepEqual([...seen].sort(), ['saving', 'watching'])
  })
})
