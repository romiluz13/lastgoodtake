#!/usr/bin/env node
// Speaks enough of Chrome's protocol for src/camera.js. The picture of a page is its text.
import fs from 'node:fs'

const send = (message) => fs.writeSync(4, `${JSON.stringify(message)}\0`)
const values = [['film.open', { error: 'The stand-in makes no films.' }], ['nextjs-portal', { overlay: false, blank: false }], ['getAnimations', false], ['createImageBitmap', 1]]
let url = 'about:blank'
let words = ''

async function answer({ id, method, params = {}, sessionId }) {
  let result = { browserContextId: 'context', targetId: 'tab', sessionId: 'session' }
  if (method === 'Page.navigate') {
    try {
      const response = await fetch(params.url, { headers: { 'x-pid': String(process.pid), 'x-flags': process.argv.slice(2).filter((flag) => /^--[\w-]+$/.test(flag)).join(' ') } })
      words = await response.text()
      url = response.url
      setTimeout(send, 0, { method: 'Page.loadEventFired', params: {}, sessionId })
    } catch {
      result = { errorText: 'net::ERR_CONNECTION_REFUSED' }
    }
  }
  if (method === 'Page.getLayoutMetrics') result = { cssContentSize: { height: 700 } }
  if (method === 'Page.captureScreenshot') result = { data: Buffer.from(words).toString('base64') }
  if (method === 'Page.getNavigationHistory') result = { currentIndex: 0, entries: [{ url }] }
  if (method === 'Runtime.evaluate') result = { result: { value: values.find(([part]) => params.expression.includes(part))?.[1] ?? true } }
  send({ id, result, sessionId })
  if (method === 'Browser.close') process.exit(0)
}

let rest = ''
fs.createReadStream(null, { fd: 3 }).on('data', (chunk) => {
  const messages = (rest + chunk).split('\0')
  rest = messages.pop()
  for (const message of messages) answer(JSON.parse(message))
}).on('end', () => process.exit(0))
