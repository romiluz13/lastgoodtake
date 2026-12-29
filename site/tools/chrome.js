import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PLACES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]

export async function openChrome(flags = []) {
  const binary = PLACES.find((place) => place && existsSync(place))
  if (!binary) throw new Error('No Chrome found. Set CHROME to its path.')
  const profile = mkdtempSync(join(tmpdir(), 'lastgoodtake-site-'))
  const child = spawn(binary, [
    '--headless=new', '--remote-debugging-pipe', '--use-mock-keychain', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
    '--hide-scrollbars', '--force-color-profile=srgb', ...flags, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })

  let lastId = 0
  let buffered = ''
  const waiting = new Map()
  const listeners = new Set()

  child.stdio[4].setEncoding('utf8')
  child.stdio[4].on('data', (chunk) => {
    const parts = (buffered + chunk).split('\0')
    buffered = parts.pop()
    for (const part of parts) {
      const message = JSON.parse(part)
      if (!message.id) { for (const listen of listeners) listen(message); continue }
      const { resolve, reject, method } = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.error) reject(new Error(`${method}: ${message.error.message}`))
      else resolve(message.result)
    }
  })
  child.on('exit', () => {
    for (const { reject, method } of waiting.values()) reject(new Error(`Chrome closed during ${method}`))
    waiting.clear()
  })

  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++lastId
    waiting.set(id, { resolve, reject, method })
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })

  async function openPage({ width, height, scale = 1, touch = false, reducedMotion = false, script = true }) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    const call = (method, params) => send(method, params, sessionId)
    const seen = { requests: [], problems: [] }
    const once = new Map()
    listeners.add((message) => {
      if (message.sessionId !== sessionId) return
      const { method, params } = message
      if (method === 'Network.requestWillBeSent') seen.requests.push(params.request.url)
      if (method === 'Network.responseReceived' && params.response.status >= 400) seen.problems.push(`${params.response.status} ${params.response.url}`)
      if (method === 'Network.loadingFailed' && !params.canceled) seen.problems.push(`failed: ${params.errorText}`)
      if (method === 'Runtime.exceptionThrown') seen.problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
      if (method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(params.type)) seen.problems.push(params.args.map((arg) => arg.value ?? arg.description).join(' '))
      once.get(method)?.(params)
    })
    await call('Page.enable')
    await call('Runtime.enable')
    await call('Network.enable')
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: touch })
    await call('Emulation.setTouchEmulationEnabled', { enabled: touch })
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reducedMotion ? 'reduce' : 'no-preference' }] })
    if (!script) await call('Emulation.setScriptExecutionDisabled', { value: true })

    const page = {
      seen,
      call,
      next: (event) => new Promise((resolve) => once.set(event, resolve)),
      async go(url) {
        const loaded = page.next('Page.loadEventFired')
        await call('Page.navigate', { url })
        await loaded
      },
      async evaluate(work, ...args) {
        const expression = typeof work === 'function' ? `(${work})(...${JSON.stringify(args)})` : work
        const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
        return result.value
      },
      async until(work, { limit = 10000, what = String(work) } = {}, ...args) {
        const end = Date.now() + limit
        while (Date.now() < end) {
          if (await page.evaluate(work, ...args)) return
          await new Promise((resolve) => setTimeout(resolve, 40))
        }
        throw new Error(`Waited ${limit} ms for: ${what}`)
      },
      async press(key, { code = key, keyCode, text } = {}) {
        const event = { key, code, windowsVirtualKeyCode: keyCode, text }
        await call('Input.dispatchKeyEvent', { type: 'keyDown', ...event })
        await call('Input.dispatchKeyEvent', { type: 'keyUp', ...event, text: undefined })
      },
      async mouse(type, x, y, extra = {}) {
        await call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...extra })
      },
      async picture(options = {}) {
        const { data } = await call('Page.captureScreenshot', { format: 'png', ...options })
        return Buffer.from(data, 'base64')
      },
      close: () => send('Target.closeTarget', { targetId }),
    }
    return page
  }

  return {
    openPage,
    async close() {
      const gone = new Promise((resolve) => child.once('exit', resolve))
      send('Browser.close').catch(() => {})
      const timer = setTimeout(() => child.kill('SIGKILL'), 4000)
      await gone
      clearTimeout(timer)
      rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    },
  }
}
