import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { describe, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { serveStatic } from '../src/devserver.js'
import { openSession } from '../src/session.js'
import { frames, page, project, quiet, settled, start, until } from './sheet-helpers.js'

const words = (session) => session.state().cards.map((card) => card.prompt)
const cover = (card) => card.frames.find((frame) => frame.id === card.cover)

describe('one card per prompt', { concurrency: 4 }, () => {
  test('each prompt becomes a card with its words and a picture, newest last', async (t) => {
    const app = project()
    const session = await start(t, app)
    await settled(session, 1)
    app.prompt('Make it pop.')
    app.write({ 'index.html': page('Pop!', 'gold') })
    await settled(session, 2)
    app.prompt('Bigger logo.')
    app.write({ 'index.html': page('LOGO', 'tomato') })
    await settled(session, 3)
    const { cards, project: name } = session.state()
    assert.equal(name, 'lamp-shop')
    assert.deepEqual(words(session), [null, 'Make it pop.', 'Bigger logo.'])
    assert.deepEqual(cards.map((card) => [cover(card).shot, cover(card).state]), [[true, 'ok'], [true, 'ok'], [true, 'ok']])
    assert.deepEqual(cards.map((card) => card.ago), [2, 1, 0])
    assert.deepEqual(cards.map((card) => card.now), [false, false, true])
    const pictures = cards.map((card) => fs.readFileSync(session.shotPath(card.cover), 'base64'))
    assert.equal(new Set(pictures).size, 3)
  })

  test('frames in between sit behind the card, which shows the last one that is not broken', async (t) => {
    let status = 200
    const server = http.createServer((request, response) => {
      response.writeHead(status, { 'content-type': 'text/html' })
      response.end(fs.readFileSync(`${app.root}/index.html`))
    })
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    t.after(() => server.close())
    const app = project()
    const session = await start(t, app, { url: `http://127.0.0.1:${server.address().port}/` })
    await settled(session, 1)
    app.prompt('Add a menu.')
    app.write({ 'index.html': page('Menu') })
    await settled(session, 2)
    status = 500
    app.write({ 'index.html': page('Oops') })
    await settled(session, 3)
    const { cards } = session.state()
    assert.equal(cards.length, 2)
    assert.deepEqual(cards[1].frames.map((frame) => frame.state), ['ok', 'broken'])
    assert.equal(cards[1].cover, 2)
    assert.equal(cards[1].frames[1].reason, 'The page answered with error 500.')
  })

  test('two agents at work are both named, and nothing is guessed without a prompt', async (t) => {
    const app = project()
    app.prompt('Make it pop.')
    await wait(5)
    app.askCodex('Fix the footer.')
    const session = await start(t, app)
    await settled(session, 1)
    const [card] = session.state().cards
    assert.deepEqual([card.agent, card.sessions], ['codex and claude', 2])
  })

  test('a change that cannot be seen says so, and a change nobody made takes no frame', async (t) => {
    const app = project({ 'index.html': page('First'), 'server.js': '1' })
    const session = await start(t, app)
    await settled(session, 1)
    app.prompt('Refactor the server.')
    app.write({ 'server.js': '2' })
    await settled(session, 2)
    assert.equal(session.state().cards[1].same, true)
    app.write({ 'server.js': '2' })
    await wait(1500)
    assert.equal(frames(session).length, 2)
  })

  test('another page can be photographed, and a page outside the app cannot', async (t) => {
    const app = project({ 'index.html': page('First'), 'pricing/index.html': page('Pricing') })
    const session = await start(t, app)
    await settled(session, 1)
    await assert.rejects(session.setPage('https://example.com/'), /path on this app/)
    await assert.rejects(session.setPage('//example.com/'), /path on this app/)
    await session.setPage('/pricing/')
    const all = await settled(session, 2)
    assert.deepEqual(all.map((frame) => frame.page), ['/', '/pricing/'])
    assert.equal(all[1].state, 'ok')
  })
})

describe('the picture shows the files of its frame', { concurrency: 4 }, () => {
  // Answers slowly, so that a test can change the files while the picture is taken.
  async function slowSite(t, app, during) {
    let visits = 0
    const server = http.createServer(async (request, response) => {
      if (request.url !== '/') return response.writeHead(404).end()
      const visit = ++visits
      await during(visit, 'before')
      const body = fs.readFileSync(`${app.root}/index.html`)
      await during(visit, 'after')
      response.writeHead(200, { 'content-type': 'text/html' }).end(body)
    })
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    t.after(() => { server.closeAllConnections(); server.close() })
    return `http://127.0.0.1:${server.address().port}/`
  }

  test('a picture taken while files changed is thrown away, and the new files get their own', async (t) => {
    const app = project()
    const url = await slowSite(t, app, async (visit, when) => {
      if (visit === 1 && when === 'before') app.write({ 'index.html': page('Second') })
    })
    const session = await start(t, app, { url })
    const [first, second] = await settled(session, 2)
    assert.deepEqual([first.shot, first.reason], [false, 'Files changed while this picture was taken.'])
    assert.equal(second.shot, true)
  })

  test('a change that is taken back during the picture does not fool it', async (t) => {
    const app = project()
    const url = await slowSite(t, app, async (visit, when) => {
      if (visit === 1) app.write({ 'index.html': page(when === 'before' ? 'WRONG' : 'First', when === 'before' ? 'red' : 'white') })
    })
    const session = await start(t, app, { url })
    await settled(session, 1)
    const plain = await start(t, project())
    await settled(plain, 1)
    const last = frames(session).at(-1)
    assert.deepEqual(fs.readFileSync(session.shotPath(last.id)), fs.readFileSync(plain.shotPath(1)))
  })

  test('a file that comes and goes during the picture does not fool it either', async (t) => {
    const app = project()
    const url = await slowSite(t, app, async (visit, when) => {
      const extra = `${app.root}/extra.html`
      if (visit === 1 && when === 'before') { fs.writeFileSync(extra, 'x'); fs.writeFileSync(`${app.root}/index.html.seen`, '') }
      if (visit === 1 && when === 'after') { fs.rmSync(extra); fs.rmSync(`${app.root}/index.html.seen`); visits.push(visit) } else if (when === 'after') visits.push(visit)
    })
    const visits = []
    const session = await start(t, app, { url })
    await until('its picture', () => frames(session)[0]?.shot)
    assert.ok(visits.length > 1, 'the first picture was not trusted')
  })

  test('soon after an agent that never paused stops, the last files have their picture', async (t) => {
    const app = project()
    const url = await slowSite(t, app, () => wait(500))
    const session = await start(t, app, { url })
    for (let i = 0; i < 16; i += 1) {
      app.write({ 'index.html': page(`Edit ${i}`) })
      // Not the rhythm of a timer, which would be an app that writes.
      await wait([500, 1300, 800, 1100, 600][i % 5])
    }
    await until('the last picture', () => session.state().status === 'watching' && frames(session).at(-1).shot)
    assert.equal(session.state().notice, null)
  })

  test('files that go quiet while a slow picture is taken still get their own frame', async (t) => {
    const app = project()
    let answer
    const url = await slowSite(t, app, (visit, when) => visit === 1 && when === 'before' && new Promise((done) => { answer = done }))
    const session = await start(t, app, { url })
    await until('the visit', () => answer)
    for (const [index, words] of ['b', 'c', 'd'].entries()) {
      app.write({ 'index.html': page(words) })
      await until(`frame ${index + 2}`, () => frames(session).length === index + 2, 12000)
    }
    answer()
  })

  test('a page that writes into the project on every visit does not fill the store', async (t) => {
    const app = project()
    const url = await slowSite(t, app, async (visit) => app.write({ 'visits.txt': String(visit) }))
    const session = await start(t, app, { url })
    await until('the notice', () => /page itself writes to them/.test(session.state().notice))
    const before = frames(session).length
    await wait(6000)
    assert.ok(frames(session).length - before < 3, `${frames(session).length - before} more frames in 6 s`)
  })
})

describe('going back', { concurrency: 4 }, () => {
  test('the files return, the page is photographed again, and the way forward stays open', async (t) => {
    const app = project()
    const session = await start(t, app)
    await settled(session, 1)
    app.prompt('Make it pop.')
    app.write({ 'index.html': page('Pop!', 'gold'), 'package.json': '{}' })
    await settled(session, 2)
    app.write({ 'package.json': '{}' })
    assert.match((await session.plan(1)).refused.message, /still working/)
    await quiet()
    const plan = await session.plan(1)
    assert.deepEqual([plan.refused, plan.write, plan.remove], [null, ['index.html'], ['package.json']])
    const seen = new Set()
    t.after(session.subscribe(() => seen.add(session.state().cards.length)))
    const watching = setInterval(() => seen.add(session.state().cards.length), 5)
    await session.goBack(1, plan.digest)
    clearInterval(watching)
    assert.deepEqual([...seen], [2], 'no card comes and goes on the way')
    assert.equal(app.read('index.html'), page('First'))
    await until('the new picture', () => session.state().result.looks !== 'pending')
    const { cards, result } = session.state()
    assert.deepEqual([result.kind, result.frame, result.before, result.looks, result.dependencies], ['back', 1, 3, 'same', true])
    // No new card: the mark for now moves to the card that was chosen, and the other one is set aside.
    assert.deepEqual(cards.map((card) => [card.prompt, card.now, card.aside]), [[null, true, false], ['Make it pop.', false, true]])
    assert.equal(cards[1].frames.find((frame) => frame.id === 3).shot, true)

    const forward = await session.plan(result.before)
    await session.goBack(result.before, forward.digest)
    assert.equal(app.read('index.html'), page('Pop!', 'gold'))
    assert.deepEqual(session.state().cards.map((card) => [card.now, card.aside]), [[false, false], [true, false]])
  })

  test('work after going back gets a card of its own, not the words of an old prompt', async (t) => {
    const app = project()
    const session = await start(t, app)
    await settled(session, 1)
    app.prompt('Make it pop.')
    app.write({ 'index.html': page('Pop!') })
    await settled(session, 2)
    await quiet()
    await session.goBack(1, (await session.plan(1)).digest)
    await until('the new picture', () => session.state().result.looks !== 'pending')
    app.write({ 'index.html': page('By hand') })
    await settled(session, 5)
    assert.deepEqual(words(session), [null, 'Make it pop.', null])
    app.prompt('Now a blue one.')
    app.write({ 'index.html': page('Blue', 'blue') })
    await settled(session, 6)
    const { cards, result } = session.state()
    assert.deepEqual(words(session), [null, 'Make it pop.', null, 'Now a blue one.'])
    assert.deepEqual(cards.map((card) => card.aside), [false, true, false, false])
    assert.equal(result, null)
  })
})

test('going back to a frame without a picture has nothing to compare, and does not wait for it', async (t) => {
  const app = project()
  const session = await start(t, app, { url: null })
  await until('the first frame', () => frames(session).length === 1)
  app.write({ 'index.html': page('Second') })
  await until('the second frame', () => frames(session).length === 2)
  const site = await serveStatic(app.root)
  t.after(() => site.close())
  session.setUrl(site.url)
  await until('its picture', () => frames(session)[1].shot)
  await quiet()
  await session.goBack(1, (await session.plan(1)).digest)
  await until('an end to the waiting', () => session.state().result.looks === null)
})

test('a going back that is running is not called interrupted', async (t) => {
  const many = (words) => Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`part-${index}.css`, words]))
  const app = project(many('a'))
  const session = await start(t, app, { chrome: null, url: null })
  await until('the first frame', () => frames(session).length === 1)
  app.write(many('b'))
  await until('the second frame', () => frames(session).length === 2)
  await quiet()
  const { digest } = await session.plan(1)
  const seen = new Set()
  const look = () => {
    const { status, unfinished } = session.state()
    seen.add(status)
    if (unfinished) seen.add('unfinished')
  }
  t.after(session.subscribe(look))
  const watching = setInterval(look, 1)
  await session.goBack(1, digest)
  clearInterval(watching)
  assert.ok(seen.has('watching'))
  assert.equal(seen.has('unfinished'), false)
})

describe('starting again', { concurrency: 4 }, () => {
  test('the first picture is of the page that the address names', async (t) => {
    const app = project({ 'index.html': page('Root'), 'shop/index.html': page('Shop') })
    const site = await serveStatic(app.root)
    t.after(() => site.close())
    const session = await start(t, app, { url: null })
    await until('the first frame', () => frames(session).length === 1)
    session.setUrl(`${site.url}shop/`)
    await until('its picture', () => frames(session)[0].shot)
    assert.deepEqual([frames(session)[0].page, session.state().page], ['/shop/', '/shop/'])
  })

  test('another page that is asked for is photographed, although no file changed', async (t) => {
    const app = project({ 'index.html': page('Root'), 'pricing/index.html': page('Pricing') })
    const site = await serveStatic(app.root)
    t.after(() => site.close())
    const first = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 250 })
    first.setUrl(site.url)
    await until('the first picture', () => frames(first)[0]?.shot)
    await first.close()
    const again = await start(t, app, { url: site.url, page: '/pricing/' })
    await until('the other page', () => frames(again).at(-1).page === '/pricing/' && frames(again).at(-1).shot)
  })

  test('an interrupted going back that is finished still says that dependencies changed', async (t) => {
    const app = project({ 'index.html': page('First'), 'package.json': '1' })
    const first = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 250, chrome: null })
    await until('the first frame', () => frames(first).length === 1)
    await first.close()
    app.write({ 'index.html': page('Second'), 'package.json': '2' })
    const killer = new URL('./store-kill-child.js', import.meta.url).pathname
    spawnSync(process.execPath, [killer, app.root, app.home, 'back', '3'])
    const session = await start(t, app, { chrome: null })
    assert.equal(session.state().unfinished.frame, 1)
    await assert.rejects(session.goBack(1, 'x'), /halfway/)
    await session.resolve('finish')
    assert.deepEqual([app.read('package.json'), session.state().result.dependencies, session.state().unfinished], ['1', true, null])
  })

  test('what to do when no page was found stays on the sheet while files change', async (t) => {
    const app = project()
    const session = await start(t, app, { url: null })
    await until('the first frame', () => frames(session).length === 1)
    session.setProblem('No web page was found.')
    app.write({ 'index.html': page('Second') })
    await until('a new frame', () => frames(session).length === 2)
    assert.deepEqual([session.state().error, session.state().status], ['No web page was found.', 'watching'])
  })
})

describe('when something is missing', { concurrency: 4 }, () => {
  test('without Chrome the files are still saved, and it says why there is no picture', async (t) => {
    const app = project()
    const session = await start(t, app, { chrome: null })
    await settled(session, 1)
    const { notice, cards } = session.state()
    assert.match(notice, /Chrome or Chromium was not found.*files are still saved/)
    assert.deepEqual([cards[0].frames[0].shot, cards[0].frames[0].state], [false, 'nopicture'])
  })

  test('files are saved before the dev server answers, and the picture follows', async (t) => {
    const app = project()
    const session = await start(t, app, { url: null })
    await until('the first frame', () => frames(session).length === 1 && session.state().status === 'waiting')
    const other = await start(t, project(), {})
    session.setUrl(other.state().url)
    await settled(session, 1)
    await until('its picture', () => frames(session)[0].shot)
  })

  test('a file that Git tracks and Last Good Take skips is named', async (t) => {
    const { git } = await import('./store-helpers.js')
    const app = project({ 'index.html': page('First'), 'shop.db': 'rows' })
    git(app.root, 'init', '-q', '-b', 'main')
    git(app.root, 'add', '.')
    const session = await start(t, app)
    await settled(session, 1)
    assert.deepEqual(session.state().skipped, [{ path: 'shop.db', why: 'a database' }])
  })
})
