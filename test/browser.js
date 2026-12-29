import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { openCamera } from '../src/camera.js'
import { until } from './sheet-helpers.js'

const BIN = new URL('../bin/lastgoodtake.js', import.meta.url).pathname
const FOLDER = new URL('./fixtures/folder.mjs', import.meta.url).pathname
export const DEV_SERVER = [process.execPath, FOLDER]

/** Runs the real command in a project. Only made-up agent logs and a temporary home are in its reach. */
export async function lastgoodtake(t, app, args = DEV_SERVER, { env: more = {} } = {}) {
  const env = { ...process.env, LASTGOODTAKE_HOME: app.home, CLAUDE_CONFIG_DIR: app.homes[0], CODEX_HOME: app.homes[0], ...more }
  for (const name of Object.keys(env)) if (name.startsWith('npm_') || name === 'LASTGOODTAKE_ROOT') delete env[name]
  const child = spawn(process.execPath, [BIN, '--no-open', ...args], { cwd: app.root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  for (const from of [child.stdout, child.stderr]) from.on('data', (chunk) => { out += chunk })
  const done = new Promise((resolve) => child.once('close', resolve))
  const stop = async (signal = 'SIGTERM') => {
    if (child.exitCode === null) child.kill(signal)
    return done
  }
  t.after(() => stop())
  return {
    child, done, stop,
    out: () => out,
    url: () => until('the address of the sheet', () => {
      if (child.exitCode !== null) throw new Error(`lastgoodtake ended: ${out}`)
      return out.match(/Contact sheet: (\S+)/)?.[1]
    }),
  }
}

const KEYS = {
  Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ' ': 32,
}

/** A person at the contact sheet: they see text, and use a mouse or a keyboard. */
export async function visit(url, run, { width = 1440, height = 900, reduced = false } = {}) {
  const camera = await openCamera()
  try {
    return await camera.page('<!doctype html>', async ({ evaluate, send }) => {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
      if (reduced) await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      const go = async (address) => {
        await send('Page.navigate', { url: address })
        await until('the page', () => evaluate('document.readyState === "complete" && !!document.querySelector("main")').catch(() => false))
      }
      await go(url)
      const text = () => evaluate('document.body.innerText')
      const person = {
        evaluate, send, text, go,
        sees: (what, limit) => until(`the words ${what}`, async () => (what instanceof RegExp ? what.test(await text()) : (await text()).includes(what)), limit)
          .catch(async (error) => { throw new Error(`${error.message}. The page says:\n${await text()}`) }),
        // Waits until this many cards have their picture, as a person does before they send the next prompt.
        pictures: (count) => until(`${count} pictures`, () => evaluate(`document.querySelectorAll('#cards .shot img').length === ${count} && document.getElementById('status').textContent.startsWith('Watching')`)),
        async press(key, times = 1) {
          for (let i = 0; i < times; i += 1) {
            const event = { key, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: KEYS[key], ...(['Enter', ' '].includes(key) && { text: key === 'Enter' ? '\r' : ' ' }) }
            await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event })
            await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
          }
        },
        // Moves to what a person would point at: the smallest visible link or button with these words.
        async point(words) {
          const place = await until(`something to press named ${words}`, () => evaluate(`(() => {
            const named = [...document.querySelectorAll('a, button, summary, label, input')].filter((element) =>
              element.checkVisibility() && (element.innerText || element.ariaLabel || '').includes(${JSON.stringify(words)}))
            const found = named.sort((a, b) => a.innerText.length - b.innerText.length)[0]
            if (!found) return null
            found.scrollIntoView({ block: 'nearest', behavior: 'instant' })
            const { x, y, width, height } = found.getBoundingClientRect()
            return { x: x + width / 2, y: y + height / 2 }
          })()`))
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...place })
          return place
        },
        async click(words) {
          const place = await person.point(words)
          for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...place, button: 'left', clickCount: 1 })
        },
        // Presses Tab until the words are on the focused control, as a person without a mouse does.
        async tabTo(words, limit = 40) {
          for (let i = 0; i < limit; i += 1) {
            if (await evaluate(`document.activeElement !== document.body && (document.activeElement.innerText || document.activeElement.ariaLabel || '').includes(${JSON.stringify(words)})`)) return
            await person.press('Tab')
          }
          assert.fail(`${limit} presses of Tab never reached ${words}. The page says:\n${await text()}`)
        },
        async picture() {
          const { data } = await send('Page.captureScreenshot', { format: 'png' })
          return Buffer.from(data, 'base64')
        },
      }
      return run(person)
    })
  } finally {
    await camera.close()
  }
}

export const nameOf = (app) => path.basename(app.root)
