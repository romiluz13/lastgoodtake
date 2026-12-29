import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { LastGoodTakeError } from './errors.js'
import { readJson, writeJson } from './store/files.js'

const UI = fileURLToPath(new URL('../ui/', import.meta.url))
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp', '.mp4': 'video/mp4',
}
const LONGEST_REQUEST = 64 * 1024
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; "
    + "media-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
}

// In the project's private store: how the command finds a session that runs in another process.
const addressFile = (dir) => path.join(dir, 'sheet.json')
export const shareAddress = ({ dir, root }, url) => writeJson(addressFile(dir), { root, pid: process.pid, url })
export const forgetAddress = (dir) => fs.rmSync(addressFile(dir), { force: true })

const refusal = (status, message) => Object.assign(new Error(message), { status })

function bodyOf(request) {
  return new Promise((done, fail) => {
    let text = ''
    request.setEncoding('utf8')
    request.on('data', (chunk) => {
      text += chunk
      if (text.length > LONGEST_REQUEST) {
        fail(refusal(413, 'That is too long.'))
        request.removeAllListeners('data').resume()
      }
    })
    request.on('end', () => {
      try {
        done(JSON.parse(text))
      } catch {
        fail(refusal(400, 'That is not JSON.'))
      }
    })
    request.on('error', fail)
  })
}

/**
 * Serves the contact sheet of a session on this computer. The address holds a random part that is new every run.
 * It is part of the path, because a cookie would also be sent to every other server on 127.0.0.1.
 */
export async function serveSheet(session, { port = 0 } = {}) {
  const token = randomBytes(24).toString('base64url')
  const uiFiles = new Set(fs.readdirSync(UI, { recursive: true }).map((name) => name.split(path.sep).join('/')))
  const streams = new Set()
  let host
  let film = null

  function send(response, status, value) {
    response.writeHead(status, { ...HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(JSON.stringify(value))
  }

  // Safari plays a video only from a server that can send parts of it.
  function sendFile(request, response, file, { type = TYPES[path.extname(file)], cache = 'no-store', ...more } = {}) {
    const size = fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.statSync(file).size : null
    if (size === null) throw refusal(404, 'Not found.')
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
    const start = range ? Number(range[1]) : 0
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (range && start > end) throw refusal(416, 'There is no such part.')
    response.writeHead(range ? 206 : 200, {
      ...HEADERS, ...more, 'content-type': type, 'cache-control': cache, 'accept-ranges': 'bytes', 'content-length': end - start + 1,
      ...(range && { 'content-range': `bytes ${start}-${end}/${size}` }),
    })
    pipeline(fs.createReadStream(file, { start, end }), response, () => {})
  }

  function sendPicture(request, response, id, kind) {
    const frame = session.frame(Number(id))
    if (!(kind === 'full' ? frame?.full : frame?.shot)) throw refusal(404, 'Not found.')
    const file = kind === 'full' ? session.fullPath(frame.id) : session.shotPath(frame.id)
    // A picture never changes once it is there, and its address dies with this run.
    sendFile(request, response, file, { cache: 'private, max-age=86400, immutable' })
  }

  function stream(response) {
    response.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    let sent = null
    let due = null
    const tell = () => {
      due = null
      const state = JSON.stringify(session.state())
      if (state !== sent) response.write(`data: ${state}\n\n`)
      sent = state
    }
    tell()
    // Many small changes in one moment are one piece of news.
    const stop = session.subscribe(() => { due ??= setTimeout(tell, 30) })
    streams.add(response)
    response.on('close', () => {
      stop()
      clearTimeout(due)
      streams.delete(response)
    })
  }

  const actions = {
    async back({ id, digest }) {
      await session.goBack(id, digest)
      return session.state().result
    },
    async resolve({ choice }) {
      await session.resolve(choice)
      return session.state().result
    },
    page: ({ page }) => session.setPage(page),
    dismiss: () => session.dismiss(),
    async film({ prompts }) {
      film = await session.film({ prompts })
      return { seconds: film.seconds, width: film.width, height: film.height }
    },
  }

  async function answer(request, response) {
    if (request.headers.host !== host) throw refusal(403, 'Not from here.')
    const { origin } = request.headers
    const reading = request.method === 'GET'
    if (origin === undefined ? !reading : origin !== `http://${host}`) throw refusal(403, 'Not from here.')
    const [pathname, query] = request.url.split('?')
    if (!pathname.startsWith(`/${token}/`)) throw refusal(404, 'Not found.')
    const name = pathname.slice(token.length + 2)

    if (request.method === 'POST') {
      if (!Object.hasOwn(actions, name)) throw refusal(404, 'Not found.')
      return send(response, 200, (await actions[name]((await bodyOf(request)) ?? {})) ?? {})
    }
    if (!reading) throw refusal(405, 'Not possible.')
    if (name === 'frames') return send(response, 200, session.list())
    if (name === 'state') return send(response, 200, session.state())
    if (name === 'events') return stream(response)
    if (name === 'film.mp4' && film) {
      const more = query === 'save' ? { 'content-disposition': 'attachment; filename="lastgoodtake.mp4"' } : {}
      return sendFile(request, response, film.path, { type: 'video/mp4', ...more })
    }
    const [, kind, id] = /^(plan|shot|full)\/(\d+)$/.exec(name) ?? []
    if (kind === 'plan') return send(response, 200, await session.plan(Number(id)))
    if (kind) return sendPicture(request, response, id, kind)
    const file = name || 'index.html'
    if (!uiFiles.has(file)) throw refusal(404, 'Not found.')
    return sendFile(request, response, path.join(UI, file))
  }

  const server = http.createServer((request, response) => {
    answer(request, response).catch((error) => {
      const known = error instanceof LastGoodTakeError || error.name === 'LastGoodTakeError'
      if (!known && !error.status) console.error(error)
      if (response.headersSent) return response.destroy()
      const { code = null, message, leftAlone = [] } = error
      const shown = known || error.status ? message : `Something went wrong in Last Good Take: ${message}`
      send(response, error.status ?? (known ? 409 : 500), { code, message: shown, leftAlone })
    })
  })
  await new Promise((done, fail) => {
    server.once('error', fail)
    server.listen(port, '127.0.0.1', done)
  })
  host = `127.0.0.1:${server.address().port}`

  return {
    url: `http://${host}/${token}/`,
    close: () => new Promise((done) => {
      for (const response of streams) response.end()
      server.close(done)
      server.closeAllConnections()
    }),
  }
}

/**
 * Asks the session that process `pid` runs for this project, over the same way as the contact sheet and so by
 * the same rules. Null when that process shared no address.
 */
export function reachSession(root, pid) {
  const home = process.env.LASTGOODTAKE_HOME || path.join(os.homedir(), '.lastgoodtake')
  const { url } = fs.readdirSync(home).flatMap((name) => {
    try {
      return [readJson(addressFile(path.join(home, name)))]
    } catch {
      return []
    }
  }).find((entry) => entry.root === root && entry.pid === pid) ?? {}
  if (!url) return null

  async function ask(name, value) {
    let response
    let answer
    try {
      response = await fetch(url + name, value && { method: 'POST', headers: { origin: new URL(url).origin }, body: JSON.stringify(value) })
      answer = await response.json()
    } catch (cause) {
      throw new LastGoodTakeError('no-answer', 'Last Good Take stopped before it answered, and may have been halfway. Ask again to see where you are.', { cause })
    }
    if (!response.ok) throw new LastGoodTakeError(answer.code, answer.message, { leftAlone: answer.leftAlone })
    return answer
  }

  return {
    list: () => ask('frames'),
    plan: (id) => ask(`plan/${id}`),
    goBack: (id, digest) => ask('back', { id, digest }),
    resolve: (choice) => ask('resolve', { choice }),
    close() {},
  }
}
