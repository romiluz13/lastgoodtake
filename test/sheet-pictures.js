// Photographs every state of the contact sheet into .scratch/sheet, at 1440 and 390 px. Run: node test/sheet-pictures.js [name...]
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { serveSheet } from '../src/server.js'
import { openSession } from '../src/session.js'
import { visit } from './browser.js'
import { project, quiet, until } from './sheet-helpers.js'

const OUT = new URL('../.scratch/sheet/', import.meta.url).pathname
const TAKES = new URL('../site/src/pictures/', import.meta.url).pathname
const PROMPTS = ['A page for our lamp.', 'Make it pop.', 'More modern.', 'Bigger logo.', 'Can you add some life?', 'Make it more fun.', 'Can we add AI?']
const LONG = 'Rework the whole landing page. The hero should feel calmer, the lamp should be on the right, the shelf should reach both edges, and the text must stay readable on a phone. Keep the green, drop the badge, and do not touch the checkout, the footer or anything under src/api, because those are waiting for a review.'

fs.mkdirSync(OUT, { recursive: true })
const wanted = process.argv.slice(2)
const ends = []

const lamp = (take, more = '') => `<!doctype html><title>Dimble</title><style>body{margin:0;background:#163d38;color:#f3ead6;font:28px Georgia}img{display:block;width:100%}p{max-width:30em;margin:2em auto;padding:0 1em}</style><img src="take-${take}.webp">${more}`
const below = '<p>Bright enough for one more chapter.</p><p>Dim enough to sleep through the next.</p><p>Made in three colours. None of them is loud.</p>'.repeat(3)

async function stage({ prompts = PROMPTS.slice(0, 4), chrome, serve } = {}) {
  const pictures = Object.fromEntries(PROMPTS.map((_, i) => [`take-${i + 1}.webp`, fs.readFileSync(`${TAKES}take-${i + 1}.webp`)]))
  const app = project({ 'index.html': lamp(1, below), 'package.json': '{}', ...pictures })
  const mode = { status: 200, moving: false, slow: 0 }
  const site = http.createServer(async (request, response) => {
    const file = path.join(app.root, request.url === '/' ? 'index.html' : request.url)
    if (mode.slow) await wait(mode.slow)
    response.writeHead(fs.existsSync(file) ? mode.status : 404, { 'content-type': file.endsWith('.html') ? 'text/html' : 'image/webp' })
    const body = fs.existsSync(file) ? fs.readFileSync(file) : ''
    response.end(mode.moving && file.endsWith('.html') ? `${body}<script>setInterval(() => { document.body.style.paddingTop = Math.random() * 40 + 'px' }, 40)</script>` : body)
  })
  await new Promise((done) => site.listen(0, '127.0.0.1', done))
  if (prompts.length) app.prompt(prompts[0])
  const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 250, chrome })
  if (serve !== false) session.setUrl(`http://127.0.0.1:${site.address().port}/`)
  const sheet = await serveSheet(session)
  const all = () => session.state().cards.flatMap((card) => card.frames)
  const still = (count) => until(`${count} frames`, () => session.state().status !== 'saving' && session.state().status !== 'photographing' && all().length >= count && all(), 40000)
  const send = async (prompt, files) => {
    const count = all().length
    app.prompt(prompt)
    app.write(files)
    await still(count + 1)
  }
  if (serve !== false) await still(1)
  for (const [i, prompt] of prompts.entries()) if (i) await send(prompt, { 'index.html': lamp(i % 7 + 1, below), [`src/part-${i}.css`]: `${i}` })
  ends.push(async () => { site.closeAllConnections(); site.close(); await sheet.close().catch(() => {}); await session.close() })
  return { app, session, sheet, mode, send, still, back: async (id) => { await quiet(); await session.goBack(id, (await session.plan(id)).digest); await until('the picture', () => session.state().result.looks !== 'pending') } }
}

async function both(name, sheet, { hash = '', does, height, whole = false, reduced } = {}) {
  for (const width of [1440, 390]) {
    await visit(sheet.url + hash, async (person) => {
      await wait(900)
      if (does) await does(person, width)
      await wait(500)
      if (whole) {
        const tall = await person.evaluate('document.documentElement.scrollHeight')
        await person.send('Emulation.setDeviceMetricsOverride', { width, height: Math.min(tall, 6000), deviceScaleFactor: 1, mobile: false })
        await wait(700)
      }
      const wide = await person.evaluate('document.documentElement.scrollWidth')
      if (wide > width) console.log(`${name}-${width}: ${wide - width} px too wide`)
      fs.writeFileSync(`${OUT}${name}-${width}.png`, await person.picture())
    }, { width, height: height ?? (width === 390 ? 844 : 900), reduced })
  }
  console.log(name)
}

const states = {
  async journey() {
    const s = await stage()
    await both('sheet', s.sheet, { whole: true })
    await quiet()
    await both('card', s.sheet, { hash: '#1', whole: true, does: (person) => person.sees(/files? will/) })
    await both('card-now', s.sheet, { hash: '#4', whole: true })
    await both('focus', s.sheet, { does: async (person) => { await person.tabTo('More modern') } })
    await both('page-refused', s.sheet, { does: async (person) => {
      await person.evaluate(`document.getElementById('page').focus()`)
      await person.send('Input.insertText', { text: 'https://example.com' })
      await person.press('Enter')
      await person.sees('Type a path')
    } })
  },
  async back() {
    const s = await stage()
    await s.back(1)
    await both('back', s.sheet, { whole: true, does: (person) => person.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }) })
    await both('back-reduced-motion', s.sheet, { whole: true, reduced: true })
    await both('change-your-mind', s.sheet, { hash: `#${s.session.state().result.before}`, whole: true, does: (person) => person.sees(/files? will/) })
    s.app.write({ 'src/part-9.css': 'x' })
    await both('agent-working', s.sheet, { hash: '#2', whole: true, does: async (person) => { s.app.write({ 'src/part-9.css': String(Math.random()) }); await person.sees('still working') } })
  },
  async first() {
    const s = await stage({ prompts: [] })
    await both('one-card', s.sheet)
  },
  async waiting() {
    const s = await stage({ prompts: [], serve: false })
    await until('the frame', () => s.session.state().cards.length)
    await both('waiting-for-server', s.sheet)
  },
  async noChrome() {
    const s = await stage({ chrome: null, prompts: PROMPTS.slice(0, 2) })
    await both('no-chrome', s.sheet, { whole: true })
    await both('no-chrome-card', s.sheet, { hash: '#1', whole: true })
  },
  async troubled() {
    const s = await stage({ prompts: PROMPTS.slice(0, 2) })
    await s.send('Refactor the server.', { 'src/server.js': '2' })
    s.mode.moving = true
    await s.send('Animate everything.', { 'index.html': lamp(5) })
    s.mode.moving = false
    s.mode.status = 500
    await s.send(LONG, { 'index.html': lamp(6) })
    await both('broken-moving-same', s.sheet, { whole: true })
    await both('broken-card', s.sheet, { hash: '#5', whole: true, does: async (person) => { await quiet(); await person.sees(/still working|like this|will/) } })
    s.mode.status = 200
    s.mode.slow = 2500
    s.app.prompt('Slow one.')
    s.app.write({ 'index.html': lamp(7) })
    await wait(700)
    await both('taking-the-picture', s.sheet)
    await s.still(6)
  },
  async between() {
    const s = await stage({ prompts: PROMPTS.slice(0, 2) })
    for (const take of [3, 4, 6]) {
      const count = s.session.state().cards.at(-1).frames.length
      s.app.write({ 'index.html': lamp(take) })
      await until('one more', () => s.session.state().cards.at(-1).frames.length > count && s.session.state().status === 'watching')
    }
    await quiet()
    await both('in-between', s.sheet, { hash: '#3', whole: true, does: (person) => person.sees(/files? will/) })
  },
  async refused() {
    const s = await stage({ prompts: PROMPTS.slice(0, 2) })
    const git = (...args) => spawnSync('git', ['-C', s.app.root, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args])
    git('init', '-q', '-b', 'main')
    git('add', '.')
    git('commit', '-qm', 'x')
    await s.send(PROMPTS[2], { 'index.html': lamp(3), 'shop.db': 'rows' })
    git('switch', '-qc', 'summer')
    git('add', '-f', 'shop.db')
    git('commit', '-qam', 'y')
    await s.send(PROMPTS[3], { 'index.html': lamp(4) })
    git('commit', '-qam', 'z')
    git('switch', '-q', 'main')
    await s.send(PROMPTS[4], { 'index.html': lamp(5) })
    await quiet()
    await both('refused', s.sheet, { hash: '#4', whole: true, does: (person) => person.sees('Switch back first').catch((error) => console.log(error.message)) })
  },
  async film() {
    const s = await stage({ prompts: PROMPTS })
    await both('film', s.sheet, {
      does: async (person) => {
        await person.click('Make a film')
        await person.click('Make the film')
        await until('the film', () => person.evaluate(`document.getElementById('film-video').readyState >= 2`), 60000)
      },
    })
  },
  async leftAlone() {
    const s = await stage({ prompts: PROMPTS.slice(0, 1) })
    const git = (...args) => spawnSync('git', ['-C', s.app.root, ...args])
    s.app.write({ 'shop.db': 'rows', '.env': 'KEY=1' })
    git('init', '-q', '-b', 'main')
    git('add', 'shop.db', 'index.html')
    await s.send(PROMPTS[1], { 'index.html': lamp(2) })
    await both('git-tracks-skipped', s.sheet, { does: (person) => person.click('Git tracks') })
    await s.back(1)
    await both('left-alone', s.sheet, { whole: true, does: (person) => person.click('left alone') })
  },
  async interrupted() {
    const app = project({ 'index.html': lamp(1), 'take-1.webp': fs.readFileSync(`${TAKES}take-1.webp`), 'take-2.webp': fs.readFileSync(`${TAKES}take-2.webp`) })
    const first = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 250 })
    const { serveStatic } = await import('../src/devserver.js')
    const site = await serveStatic(app.root)
    first.setUrl(site.url)
    await until('one', () => first.state().status === 'watching' && first.state().cards[0]?.frames[0].shot)
    app.prompt(PROMPTS[1])
    app.write({ 'index.html': lamp(2) })
    await until('two', () => first.state().status === 'watching' && first.state().cards[1]?.frames[0].shot)
    await first.close()
    spawnSync(process.execPath, [new URL('./store-kill-child.js', import.meta.url).pathname, app.root, app.home, 'back', '3'])
    const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 250 })
    session.setUrl(site.url)
    const sheet = await serveSheet(session)
    ends.push(async () => { await sheet.close(); await session.close(); await site.close() })
    await both('interrupted', sheet, { whole: true })
  },
  async stopped() {
    for (const width of [1440, 390]) {
      const s = await stage({ prompts: PROMPTS.slice(0, 2) })
      await visit(s.sheet.url, async (person) => {
        await wait(800)
        await s.sheet.close()
        await person.sees('Last Good Take has stopped')
        fs.writeFileSync(`${OUT}stopped-${width}.png`, await person.picture())
      }, { width, height: width === 390 ? 844 : 900 })
    }
    console.log('stopped')
  },
  async empty() {
    // The first moments, held still: a session that is still reading its files.
    const slim = { project: 'lamp-shop', url: null, page: '/', status: 'saving', progress: { done: 8200, total: 20000 }, notice: null, error: null, unfinished: null, cards: [], skipped: [], result: null, pictures: true }
    const sheet = await serveSheet({ state: () => slim, subscribe: () => () => {} })
    ends.push(() => sheet.close())
    await both('first-frame', sheet)
  },
  async hundred() {
    // A hundred cards from seven pictures; the store is not part of this one.
    const start = Date.parse('2026-10-01T09:00:00')
    const cards = Array.from({ length: 100 }, (_, i) => {
      const frame = { id: i + 1, at: new Date(start + i * 7 * 60000).toISOString(), page: '/', shot: true, full: false, state: 'ok', reason: null, back: null }
      return { promptId: `p${i}`, prompt: i % 9 === 4 ? LONG : PROMPTS[i % 7], agent: 'claude', sessions: 1, at: frame.at, frames: [frame], cover: i + 1, now: i === 99, aside: i > 60 && i < 75, ago: 99 - i - (i <= 60 ? 14 : 0), same: false }
    })
    const slim = { project: 'lamp-shop', url: 'http://localhost:5173/', page: '/', status: 'watching', progress: null, notice: null, error: null, unfinished: null, cards, skipped: [], result: null, pictures: true }
    const sheet = await serveSheet({ state: () => slim, subscribe: () => () => {}, frame: (id) => cards[id - 1].frames[0], shotPath: (id) => `${TAKES}take-${(id - 1) % 7 + 1}.webp` })
    ends.push(() => sheet.close())
    await both('hundred-cards', sheet)
  },
}

for (const [name, run] of Object.entries(states)) {
  if (wanted.length && !wanted.includes(name)) continue
  try {
    await run()
  } catch (error) {
    console.error(`${name}: ${error.stack}`)
    process.exitCode = 1
  }
  for (const end of ends.splice(0).reverse()) await end()
}
process.exit()
