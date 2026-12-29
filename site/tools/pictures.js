import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { openChrome } from './chrome.js'
import { serve } from './serve.js'

const out = fileURLToPath(new URL('../evidence/', import.meta.url))
const web = await serve(fileURLToPath(new URL('../dist', import.meta.url)))
const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844, scale: 2, touch: true }
await mkdir(out, { recursive: true })

const still = () => document.documentElement.dataset.film === 'still'
const press = (id) => document.getElementById(id).click()
const pause = (time) => new Promise((resolve) => setTimeout(resolve, time))

async function shoot(chrome, name, screen) {
  const page = await chrome.openPage(screen)
  await page.go(web.url)
  await page.until(still)
  const keep = async (part, options) => writeFile(`${out}${name}-${part}.jpg`, await page.picture({ format: 'jpeg', quality: 84, ...options }))
  await keep('1-bad-take')
  await page.evaluate(press, 'go-back')
  if (!screen.reducedMotion && name !== 'no-webgl') {
    await pause(520)
    await keep('2-running-back')
  }
  await page.until(still)
  await pause(900)
  await keep('3-there-it-is')
  await page.evaluate(press, 'go-back')
  await page.until(still)
  for (let prompt = 0; prompt < 3; prompt++) {
    await page.evaluate(press, 'next-prompt')
    await page.until(still)
  }
  await pause(600)
  await keep('4-last-prompt')
  for (const image of ['.roll li:nth-child(1) img', '.roll li:nth-child(2) img', '.roll li:nth-child(3) img']) {
    await page.evaluate(async (selector) => { document.querySelector(selector).scrollIntoView({ behavior: 'instant' }); await document.querySelector(selector).decode() }, image)
  }
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }))
  const height = await page.evaluate(() => document.documentElement.scrollHeight)
  await keep('5-whole-page', { captureBeyondViewport: true, clip: { x: 0, y: 0, width: screen.width, height, scale: screen.touch ? 0.6 : 0.7 } })
  await page.close()
}

const chrome = await openChrome()
await shoot(chrome, 'desktop', DESKTOP)
await shoot(chrome, 'phone', PHONE)
await shoot(chrome, 'reduced-motion-desktop', { ...DESKTOP, reducedMotion: true })
await shoot(chrome, 'reduced-motion-phone', { ...PHONE, reducedMotion: true })
await chrome.close()

const blind = await openChrome(['--disable-3d-apis'])
await shoot(blind, 'no-webgl', DESKTOP)
await blind.close()
web.close()
