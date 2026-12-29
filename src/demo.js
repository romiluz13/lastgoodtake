import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { serveStatic } from './devserver.js'
import { serveSheet } from './server.js'
import { openSession } from './session.js'

const DEMO = new URL('../demo/', import.meta.url)
const TAKES = [
  ['A page for our lamp.', '1-a-page-for-our-lamp'],
  ['Make it pop.', '2-make-it-pop'],
  ['More modern.', '3-more-modern'],
  ['Bigger logo.', '4-bigger-logo'],
]
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const PLAYING = 'Scripted demo: watch the page get worse.'
const YOUR_TURN = `Scripted demo: your turn. Open “${TAKES[0][0]}” and press “Go back to this one”.`
// Long enough to see one card arrive before the next prompt is sent.
const BEAT = 1200
const LIMIT = 30_000

async function until(check, signal, limit = LIMIT) {
  const end = Date.now() + limit
  while (!(await check()) && Date.now() < end) await wait(100, undefined, { signal })
}

const pictured = (session, count) => () => {
  const { cards, status, pictures } = session.state()
  const frame = cards[count - 1]?.frames.at(-1)
  return status === 'watching' && frame && (frame.shot || !pictures)
}

// The contact sheet's one line of help, added from outside so that the sheet needs to know nothing about the demo.
// It asks for going back only once that works, and goes once the visitor has done it.
function withHint(session) {
  const listeners = new Set()
  let hint = PLAYING
  return {
    ...session,
    state() {
      const state = session.state()
      const wentBack = state.cards.some((card) => card.frames.some((frame) => frame.back !== null))
      return wentBack ? state : { ...state, notice: state.notice ?? hint }
    },
    subscribe(listener) {
      listeners.add(listener)
      const stop = session.subscribe(listener)
      return () => {
        listeners.delete(listener)
        stop()
      }
    },
    handOver() {
      hint = YOUR_TURN
      for (const listener of listeners) listener()
    },
  }
}

/**
 * Plays an agent that makes a lamp page worse, then leaves the visitor to go back to the good one.
 * The project, its store, the agent's log and Chrome's profile are all in one temporary folder.
 */
export async function runDemo({ openSheet }) {
  const stop = new AbortController()
  const stopped = () => stop.abort()
  for (const signal of SIGNALS) process.on(signal, stopped)
  const { signal } = stop

  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-demo-')))
  const at = (...names) => path.join(folder, ...names)
  const project = at('dimble-scripted-demo')
  const log = at('agent', 'projects', 'dimble', 'session.jsonl')
  for (const dir of [project, path.dirname(log), at('tmp')]) fs.mkdirSync(dir, { recursive: true })
  const temporary = process.env.TMPDIR
  process.env.TMPDIR = at('tmp')

  // `open` hands its environment on to a browser it starts, and that browser outlives the demo's folder.
  function openOutside(url) {
    if (temporary === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = temporary
    openSheet(url)
    process.env.TMPDIR = at('tmp')
  }

  // In the shape Claude Code logs a typed prompt, which is how Last Good Take learns the words.
  function play([prompt, name], number) {
    const record = {
      type: 'user', uuid: `demo-${number}`, cwd: project, timestamp: new Date().toISOString(),
      origin: { kind: 'human' }, promptSource: 'typed', message: { role: 'user', content: prompt },
    }
    fs.appendFileSync(log, `${JSON.stringify(record)}\n`)
    fs.writeFileSync(path.join(project, 'index.html'), fs.readFileSync(new URL(`${name}.html`, DEMO)))
    console.log(`  Prompt ${number} of ${TAKES.length}: “${prompt}”`)
  }

  let session
  let shown
  let sheet
  let site
  try {
    console.log(`This is a scripted demo. No agent runs: a script plays one, on a made-up page for a lamp.
Nothing of yours is touched and nothing is sent anywhere. Ctrl+C deletes the demo.
Temporary folder: ${folder}

Watch the page get worse. Then open the card “${TAKES[0][0]}” and press “Go back to this one”.
`)
    site = await serveStatic(project)
    play(TAKES[0], 1)
    session = await openSession(project, { home: at('store'), homes: [at('agent')], offline: true, quiet: 300 })
    shown = withHint(session)
    sheet = await serveSheet(shown)
    console.log(`\nContact sheet: ${sheet.url}\nThe lamp page: ${site.url}\n`)
    session.setUrl(site.url)
    await until(pictured(session, 1), signal)
    openOutside(sheet.url)
    for (let index = 1; index < TAKES.length; index += 1) {
      await wait(BEAT, undefined, { signal })
      play(TAKES[index], index + 1)
      await until(pictured(session, index + 1), signal)
    }
    // Going back is refused while files have only just changed, so the turn is handed over when it works.
    const first = session.state().cards[0].frames[0].id
    await until(async () => (await session.plan(first)).refused?.code !== 'busy', signal)
    shown.handOver()
    console.log(`
Your turn. The page got worse with every prompt.
  1. In the contact sheet, open the card “${TAKES[0][0]}”, the oldest one.
  2. Press “Go back to this one”.
Then reload the lamp page: the good lamp is back.
Press Ctrl+C to end the demo.`)
    await new Promise((done) => {
      signal.addEventListener('abort', done)
      if (signal.aborted) done()
    })
  } catch (error) {
    if (error.name !== 'AbortError') throw error
  } finally {
    try {
      // A session closed while its Chrome is still starting would leave that Chrome running.
      if (session) await until(() => !['saving', 'photographing'].includes(session.state().status), undefined, 2 * LIMIT)
      await sheet?.close()
      await session?.close()
      await site?.close()
    } finally {
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      console.log('\nThe demo is over, and its temporary folder is deleted.')
      for (const name of SIGNALS) process.off(name, stopped)
    }
  }
}
