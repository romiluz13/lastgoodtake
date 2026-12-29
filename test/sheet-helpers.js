import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { serveStatic } from '../src/devserver.js'
import { openSession } from '../src/session.js'
import { claude, codex, writeLog } from './fixtures/logs.js'
import { tempDir, write } from './store-helpers.js'

export const page = (words, colour = 'white') =>
  `<!doctype html><title>app</title><body style="margin:0;background:${colour}"><h1 style="font-size:90px">${words}</h1>`

export async function until(what, check, limit = 25000) {
  const end = Date.now() + limit
  for (;;) {
    const found = await check()
    if (found) return found
    if (Date.now() > end) throw new Error(`Waited ${limit / 1000} s for ${what}`)
    await wait(60)
  }
}

/** A project outside Git with a web page, and made-up agent logs beside it. */
export function project(files = { 'index.html': page('First') }) {
  const root = tempDir('lamp-shop')
  const beside = path.dirname(root)
  write(root, files)
  const agents = path.join(beside, 'agents')
  const said = []
  let count = 0
  const stamp = (record, at) => ({ ...record, timestamp: new Date(at).toISOString() })
  return {
    root,
    home: path.join(beside, 'home'),
    homes: [agents],
    // What the person typed to Claude Code just now.
    prompt(text) {
      said.push(stamp(claude.typed(root, 0, text), Date.now()))
      writeLog(path.join(agents, 'projects/lamp/one.jsonl'), said)
    },
    // The same, to a Codex session that works beside it.
    askCodex(text) {
      const now = Date.now()
      const records = [stamp(codex.meta(root), now - 2), stamp(codex.turn(root, 0), now - 1), stamp(codex.user(0, text, `codex-${++count}`), now)]
      writeLog(path.join(agents, 'sessions/2026/10/01/two.jsonl'), records)
    },
    write: (more) => write(root, more),
    read: (name) => fs.readFileSync(path.join(root, name), 'utf8'),
  }
}

/** A session on that project, with its page served, once it has its first frame. */
export async function start(t, app, options = {}) {
  const site = options.url === undefined ? await serveStatic(app.root) : null
  const session = await openSession(app.root, { home: app.home, homes: app.homes, quiet: 250, ...options })
  t.after(async () => {
    await session.close()
    await site?.close()
  })
  session.setUrl(options.url ?? site?.url ?? null)
  return session
}

export const frames = (session) => session.state().cards.flatMap((card) => card.frames)
export const settled = (session, count) =>
  until(`${count} frames with a result`, () => {
    const { cards, status } = session.state()
    const all = cards.flatMap((card) => card.frames)
    return status === 'watching' && all.length >= count && all
  })
export const quiet = () => wait(5200)
