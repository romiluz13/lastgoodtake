import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { takes } from '../takes/takes.js'
import { openChrome } from './chrome.js'

const out = fileURLToPath(new URL('../src/pictures/', import.meta.url))
await mkdir(out, { recursive: true })
const chrome = await openChrome()
try {
  const page = await chrome.openPage({ width: 1200, height: 800 })
  for (const [index, take] of takes.entries()) {
    await page.evaluate((html) => { document.open(); document.write(html); document.close() }, take.html)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    await writeFile(`${out}take-${index + 1}.webp`, await page.picture({ format: 'webp', quality: 86 }))
  }
} finally {
  await chrome.close()
}
