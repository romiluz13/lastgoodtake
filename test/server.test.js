import assert from 'node:assert/strict'
import http from 'node:http'
import { describe, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { serveSheet } from '../src/server.js'
import { page, project, quiet, settled, start, until } from './sheet-helpers.js'

// fetch() does not let a test lie about Host, so this asks by hand.
function ask(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((done, fail) => {
    const request = http.request(url, { method, headers }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => {
        const bytes = Buffer.concat(chunks)
        done({ status: response.statusCode, headers: response.headers, bytes, text: bytes.toString(), json: () => JSON.parse(bytes) })
      })
    })
    request.on('error', fail)
    request.end(body)
  })
}

async function open(t, app = project(), options) {
  const session = await start(t, app, options)
  const sheet = await serveSheet(session)
  t.after(() => sheet.close())
  const origin = new URL(sheet.url).origin
  const post = (name, value, headers = {}) =>
    ask(sheet.url + name, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) })
  return { app, session, url: sheet.url, origin, post, get: (name, headers) => ask(sheet.url + name, { headers }) }
}

describe('who may talk to the contact sheet', { concurrency: 4 }, () => {
  test('it listens on this computer only, behind a new address every run', async (t) => {
    const [one, two] = [await open(t, project(), { chrome: null }), await open(t, project(), { chrome: null })]
    assert.match(one.url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32,}\/$/)
    assert.notEqual(new URL(one.url).pathname, new URL(two.url).pathname)
    assert.equal((await one.get('')).status, 200)
    for (const guess of ['/', '/state', '/wrong/state', new URL(two.url).pathname]) assert.equal((await ask(one.origin + guess)).status, 404, guess)
  })

  test('another web site can neither read it nor press its buttons', async (t) => {
    const { get, post, origin, url } = await open(t, project(), { chrome: null })
    const port = new URL(url).port
    for (const host of ['evil.example', `evil.example:${port}`, '127.0.0.1', '127.0.0.1:1']) {
      assert.equal((await get('state', { host })).status, 403, host)
    }
    for (const from of ['http://evil.example', 'null', 'http://127.0.0.1:1', `http://localhost:${port}`]) {
      assert.equal((await get('state', { origin: from })).status, 403, from)
      assert.equal((await post('dismiss', {}, { origin: from })).status, 403, from)
    }
    assert.equal((await ask(`${url}dismiss`, { method: 'POST', body: '{}' })).status, 403, 'no origin at all')
    assert.equal((await get('state', { origin })).status, 200)
    assert.equal((await post('dismiss', {})).status, 200)
  })

  test('the page may load only its own files, and leaks its address nowhere', async (t) => {
    const { get } = await open(t, project(), { chrome: null })
    const { headers, text } = await get('')
    assert.match(headers['content-security-policy'], /default-src 'none'/)
    assert.doesNotMatch(headers['content-security-policy'], /unsafe|\*|https?:/)
    assert.match(headers['content-security-policy'], /frame-ancestors 'none'/)
    assert.equal(headers['referrer-policy'], 'same-origin')
    assert.equal(headers['x-content-type-options'], 'nosniff')
    assert.equal(headers['access-control-allow-origin'], undefined)
    for (const [, file] of text.matchAll(/(?:src|href)="([^"#]+)"/g)) assert.equal((await get(file)).status, 200, file)
    for (const file of ['../package.json', '..%2f..%2fpackage.json', 'fonts/../../package.json', 'shot/0', 'shot/x', 'shot/99', 'full/1']) {
      assert.equal((await get(file)).status, 404, file)
    }
  })
})

test('the state, its changes and the pictures arrive, and going back works', async (t) => {
  const { app, session, get, post, url } = await open(t)
  const heard = []
  const listening = http.get(`${url}events`, (response) => response.on('data', (chunk) => heard.push(chunk.toString())))
  t.after(() => listening.destroy())
  await settled(session, 1)
  app.prompt('Make it pop. <img src=x onerror=alert(1)>')
  app.write({ 'index.html': page('Pop!', 'gold') })
  await settled(session, 2)
  assert.equal((await get('state')).json().cards[1].prompt, 'Make it pop. <img src=x onerror=alert(1)>')
  await until('the news', () => heard.join('').includes('Make it pop.'))
  const picture = await get('shot/2')
  assert.deepEqual([picture.headers['content-type'], picture.bytes.toString('latin1', 8, 12)], ['image/webp', 'WEBP'])

  await quiet()
  const plan = (await get('plan/1')).json()
  assert.deepEqual(plan.write, ['index.html'])
  const stale = await post('back', { id: 1, digest: 'something else' })
  assert.deepEqual([stale.status, stale.json().code], [409, 'changed'])
  assert.equal(app.read('index.html'), page('Pop!', 'gold'))
  assert.equal((await post('back', { id: 1, digest: plan.digest })).status, 200)
  assert.equal(app.read('index.html'), page('First'))
  await until('the new picture', () => session.state().result?.looks === 'same')
})

test('mistakes are answered with a sentence, and do not stop it', async (t) => {
  const { get, post, session, url, origin } = await open(t, project(), { chrome: null })
  await settled(session, 1)
  assert.deepEqual([(await get('plan/9')).status, (await get('plan/9')).json().message], [409, 'There is no frame 9.'])
  const page = await post('page', { page: 'https://example.com' })
  assert.deepEqual([page.status, page.json().message], [409, 'Type a path on this app, such as /pricing.'])
  const headers = { origin, 'content-type': 'application/json' }
  assert.equal((await ask(`${url}back`, { method: 'POST', headers, body: '{not json' })).status, 400)
  assert.equal((await ask(`${url}back`, { method: 'POST', headers, body: JSON.stringify('x'.repeat(100_000)) })).status, 413)
  assert.equal((await ask(`${url}back`, { method: 'PUT', headers })).status, 405)
  assert.equal((await get('state')).status, 200)
})

test('closing does not wait for a browser that is still listening', async (t) => {
  const session = await start(t, project(), { chrome: null })
  const sheet = await serveSheet(session)
  let ended = false
  http.get(`${sheet.url}events`, (response) => response.on('close', () => { ended = true }).resume()).on('error', () => {})
  await wait(200)
  await Promise.race([sheet.close(), wait(2000).then(() => assert.fail('still open after 2 s'))])
  await until('the stream to end', () => ended, 1000)
})
