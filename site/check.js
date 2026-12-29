import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openChrome } from './tools/chrome.js'
import { serve } from './tools/serve.js'

const site = fileURLToPath(new URL('./', import.meta.url))
const dist = join(site, 'dist')
const results = []

async function check(name, work) {
  try {
    await work()
    results.push(true)
    console.log(`ok    ${name}`)
  } catch (error) {
    results.push(false)
    console.log(`FAIL  ${name}\n      ${error.message}`)
  }
}

function expect(actual, wanted, what) {
  if (actual !== wanted) throw new Error(`${what}: expected ${JSON.stringify(wanted)}, got ${JSON.stringify(actual)}`)
}

function ensure(truth, what) {
  if (!truth) throw new Error(what)
}

const files = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1)).sort()

const headline = () => document.querySelector('h1').textContent.replace(/\s+/g, ' ').trim()
const shown = () => document.querySelector('#takes [aria-current="true"]')?.dataset.take
const stage = () => document.documentElement.dataset.stage
const settled = (take) => document.querySelector('#takes [aria-current="true"]')?.dataset.take === take && document.documentElement.dataset.film === 'still'

async function pixels(page, clip, size) {
  const png = (await page.picture({ clip: { ...clip, scale: 1 } })).toString('base64')
  return page.evaluate(async ({ data, size }) => {
    const image = new Image()
    image.src = `data:image/png;base64,${data}`
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size })
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0, size, size)
    return [...context.getImageData(0, 0, size, size).data]
  }, { data: png, size })
}

const gateBox = () => {
  const { x, y, width, height } = document.querySelector('#gate').getBoundingClientRect()
  return { x, y, width, height }
}

async function gateColour(page) {
  const { x, y, width, height } = await page.evaluate(gateBox)
  return (await pixels(page, { x: x + width * 0.42, y: y + height * 0.42, width: width * 0.16, height: height * 0.16 }, 1)).slice(0, 3)
}

async function pencil(page) {
  const { x, y, width, height } = await page.evaluate(gateBox)
  const data = await pixels(page, { x: x - width * 0.1, y: y - height * 0.2, width: width * 1.2, height: height * 1.4 }, 300)
  let red = 0
  for (let at = 0; at < data.length; at += 4) if (data[at] > 190 && data[at + 1] < 80 && data[at + 2] < 70) red++
  return red
}

const apart = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]))
const tab = (page) => page.press('Tab', { keyCode: 9 })
const enter = (page) => page.press('Enter', { keyCode: 13, text: '\r' })

async function focus(page, id) {
  for (let step = 0; step < 30; step++) {
    if (await page.evaluate((wanted) => document.activeElement?.id === wanted, id)) return
    await tab(page)
  }
  throw new Error(`Tab never reached #${id}`)
}

await check('dist is what build.js makes from the sources', async () => {
  const { build } = await import('./tools/build.js')
  const fresh = mkdtempSync(join(tmpdir(), 'lastgoodtake-dist-'))
  try {
    await build(fresh)
    expect(files(dist).join(), files(fresh).join(), 'files')
    for (const file of files(fresh)) ensure(readFileSync(join(fresh, file)).equals(readFileSync(join(dist, file))), `${file} is stale: run node site/tools/build.js`)
  } finally {
    rmSync(fresh, { recursive: true, force: true })
  }
})

ensure(existsSync(join(dist, 'index.html')), 'site/dist/index.html does not exist')

const web = await serve(dist)
const own = (page) => {
  const elsewhere = page.seen.requests.filter((url) => !url.startsWith(web.url) && !/^(data|blob):/.test(url))
  expect(elsewhere.join(), '', 'requests to other hosts')
  expect(page.seen.problems.join('\n'), '', 'problems in the page')
}
const fits = async (page, width) => expect(await page.evaluate(() => document.documentElement.scrollWidth), width, 'page width')

const quoted = () => document.querySelector('#prompt q').textContent
const marked = () => document.querySelector('#takes [aria-current=true] .words').textContent
const explained = async (page, screen) => {
  const end = await page.evaluate(() => document.querySelector('.say p').getBoundingClientRect().bottom)
  ensure(end <= screen.height, `the sentence saying what Last Good Take is ends at ${end}, below the first screen`)
}

const SCREENS = [
  { name: 'desktop 1440', width: 1440, height: 900 },
  { name: 'phone 390', width: 390, height: 844, scale: 2, touch: true },
]

const chrome = await openChrome()
try {
  for (const screen of SCREENS) {
    await check(`${screen.name}: the film stops on the bad take, and Go back runs it to the good one`, async () => {
      const page = await chrome.openPage(screen)
      await page.go(web.url)
      expect(await page.evaluate(headline), 'It looked better three prompts ago.', 'headline')
      await page.until(() => document.documentElement.dataset.stage === 'film', { what: 'the film to open' })
      expect(await page.evaluate(quoted), await page.evaluate(marked), 'the prompt shown while the film runs, against the one marked in the list')
      await page.until(settled, { what: 'take 4 at rest' }, '4')
      expect(await page.evaluate(stage), 'film', 'stage')
      const bad = await gateColour(page)
      await fits(page, screen.width)
      const button = await page.evaluate(() => {
        const { x, y, width, height, bottom } = document.querySelector('#go-back').getBoundingClientRect()
        return { x: x + width / 2, y: y + height / 2, height, bottom }
      })
      await explained(page, screen)
      ensure(button.bottom <= screen.height, `Go back ends at ${button.bottom}, below the first screen`)
      ensure(button.height >= 44, `Go back is ${button.height} px high`)
      await page.mouse('mousePressed', button.x, button.y)
      await page.mouse('mouseReleased', button.x, button.y)
      let negative = false
      while (!(await page.evaluate(settled, '1'))) {
        const [red, green, blue] = await gateColour(page)
        negative ||= red > green + 60 && red > blue + 60
      }
      ensure(negative, 'the good take was never seen as a negative on its way back')
      expect(await page.evaluate(headline), 'There it is.', 'headline after going back')
      const landed = await page.evaluate(() => { const { y, height } = document.querySelector('#go-back').getBoundingClientRect(); return y + height / 2 })
      ensure(Math.abs(landed - button.y) < 2, `the button under the finger moved ${landed - button.y} px`)
      const good = await gateColour(page)
      ensure(apart(bad, good) > 40, `the gate looks the same before and after: ${bad} and ${good}`)
      own(page)
      await page.close()
    })
  }

  await check('one more prompt makes it four prompts ago, and the last one ends the roll', async () => {
    const page = await chrome.openPage(SCREENS[0])
    await page.go(web.url)
    await page.until(settled, { what: 'take 4 at rest' }, '4')
    for (const [take, count] of [['5', 'four'], ['6', 'five'], ['7', 'six']]) {
      await focus(page, 'next-prompt')
      await enter(page)
      await page.until(settled, { what: `take ${take} at rest` }, take)
      expect(await page.evaluate(headline), `It looked better ${count} prompts ago.`, 'headline')
    }
    await enter(page)
    expect(await page.evaluate(shown), '7', 'take after pressing at the end of the roll')
    own(page)
    await page.close()
  })

  await check('keyboard: Tab reaches Go back with a visible focus ring, Enter runs it, arrows move one take', async () => {
    const page = await chrome.openPage(SCREENS[0])
    await page.go(web.url)
    await page.until(settled, { what: 'take 4 at rest' }, '4')
    await focus(page, 'go-back')
    const ring = await page.evaluate(() => {
      const { outlineStyle, outlineWidth } = getComputedStyle(document.activeElement)
      return outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2
    })
    ensure(ring, 'no focus ring of 2 px or more on Go back')
    await enter(page)
    await page.until(settled, { what: 'take 1 at rest' }, '1')
    expect(await page.evaluate(() => document.activeElement.id), 'go-back', 'focus after going back')
    await enter(page)
    await page.until(settled, { what: 'the bad take again' }, '4')
    await page.evaluate(() => document.querySelector('#takes [aria-current="true"]').focus())
    await page.press('ArrowLeft', { keyCode: 37 })
    await page.until(settled, { what: 'take 3 at rest' }, '3')
    expect(await page.evaluate(headline), 'It looked better two prompts ago.', 'headline')
    await page.press('ArrowRight', { keyCode: 39 })
    await page.until(settled, { what: 'take 4 again' }, '4')
    await page.close()
  })

  await check('pressing Go back twice goes back once, and Put the bad one back returns to the last bad take', async () => {
    const page = await chrome.openPage(SCREENS[0])
    await page.go(web.url)
    await page.until(() => document.documentElement.dataset.film === 'running', { what: 'the film to start' })
    await page.evaluate(() => { document.querySelector('#go-back').click(); document.querySelector('#go-back').click() })
    await page.until(settled, { what: 'take 1 at rest' }, '1')
    await page.evaluate(() => document.querySelector('#go-back').click())
    await page.until(settled, { what: 'take 4 at rest' }, '4')
    await page.evaluate(() => { document.querySelector('#next-prompt').click(); document.querySelector('#next-prompt').click() })
    await page.until(settled, { what: 'take 5 at rest, one prompt sent' }, '5')
    await page.evaluate(() => { document.querySelector('#next-prompt').click(); document.querySelector('#go-back').click() })
    await page.until(settled, { what: 'take 1 at rest, before take 6 landed' }, '1')
    await page.evaluate(() => document.querySelector('#go-back').click())
    await page.until(() => document.documentElement.dataset.film === 'still', { what: 'the film to rest' })
    expect(await page.evaluate(shown), '6', 'the take that was left before it landed')
    own(page)
    await page.close()
  })

  await check('dragging the film moves it, resizing keeps it in place, and pressing Go back during the opening works', async () => {
    const page = await chrome.openPage(SCREENS[0])
    await page.go(web.url)
    await page.until(() => document.documentElement.dataset.film === 'running', { what: 'the film to start' })
    await page.evaluate(() => document.querySelector('#go-back').click())
    await page.until(settled, { what: 'take 1 at rest' }, '1')
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(await page.evaluate(shown), '1', 'take after the interrupted opening')
    const { x, y } = await page.evaluate(() => {
      const box = document.querySelector('#gate').getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    })
    await page.mouse('mousePressed', x, y)
    for (let step = 1; step <= 10; step++) await page.mouse('mouseMoved', x - step * 45, y, { buttons: 1, button: 'left' })
    await page.mouse('mouseReleased', x - 450, y)
    await page.until(() => document.documentElement.dataset.film === 'still', { what: 'the film to rest' })
    ensure(Number(await page.evaluate(shown)) > 1, 'dragging left did not move to a later take')
    const gate = () => { const { x, width } = document.querySelector('#gate').getBoundingClientRect(); return Math.round(x + width / 2) }
    await page.evaluate(() => document.querySelector('#go-back').click())
    await page.until(settled, { what: 'take 1 at rest' }, '1')
    const before = await page.evaluate(gate)
    await page.call('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false })
    await new Promise((resolve) => setTimeout(resolve, 300))
    await page.call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await page.evaluate(gate), before, 'the gate after resizing there and back')
    await page.evaluate(() => document.querySelector('#go-back').click())
    await page.until(() => document.documentElement.dataset.film === 'still', { what: 'the film to rest' })
    const from = await page.evaluate(shown)
    await page.mouse('mousePressed', x, y)
    for (let step = 1; step <= 4; step++) await page.mouse('mouseMoved', x + step * 30, y, { buttons: 1, button: 'left' })
    await new Promise((resolve) => setTimeout(resolve, 900))
    await page.mouse('mouseReleased', x + 120, y)
    await page.until(() => document.documentElement.dataset.film === 'still', { what: 'the film to rest again' })
    expect(await page.evaluate(shown), from, 'take after a short pull, a pause and letting go')
    own(page)
    await page.close()
  })

  await check('a slow film: pressing Go back early still ends on the good take, and a stalled one gives way to still frames', async () => {
    const page = await chrome.openPage(SCREENS[0])
    await page.call('Fetch.enable', { patterns: [{ urlPattern: '*film.js' }] })
    const held = page.next('Fetch.requestPaused')
    await page.go(web.url)
    const { requestId } = await held
    await page.evaluate(() => document.querySelector('#go-back').click())
    await page.call('Fetch.continueRequest', { requestId })
    await page.until(settled, { what: 'take 1 at rest' }, '1')
    expect(await page.evaluate(headline), 'There it is.', 'headline')
    own(page)
    const stalled = page.next('Fetch.requestPaused')
    await page.go(web.url)
    const late = await stalled
    await page.until(() => document.documentElement.dataset.stage === 'stills', { limit: 7000, what: 'still frames instead of an empty table' })
    expect(await page.evaluate(shown), '4', 'first take')
    await page.evaluate(() => {
      const box = () => JSON.stringify(document.querySelector('#gate').getBoundingClientRect())
      const still = box()
      window.moved = ''
      const watch = () => {
        if (box() !== still) window.moved ||= `${still} became ${box()}`
        requestAnimationFrame(watch)
      }
      watch()
    })
    await page.call('Fetch.continueRequest', { requestId: late.requestId })
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(await page.evaluate(() => window.moved), '', 'the still frame when the film arrives late')
    await page.close()
  })

  await check('switching reduced motion on during a visit leaves the still frame where it belongs', async () => {
    const calm = await chrome.openPage({ ...SCREENS[0], reducedMotion: true })
    await calm.go(web.url)
    const wanted = JSON.stringify(await calm.evaluate(gateBox))
    await calm.close()
    const page = await chrome.openPage(SCREENS[0])
    await page.go(web.url)
    await page.until(settled, { what: 'take 4 at rest' }, '4')
    await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await page.until(() => document.documentElement.dataset.stage === 'stills', { what: 'still frames' })
    expect(JSON.stringify(await page.evaluate(gateBox)), wanted, 'the still frame')
    await page.close()
  })

  for (const reducedMotion of [false, true]) {
    await check(`choosing the good take again keeps its red circle, ${reducedMotion ? 'still frames' : 'film'}`, async () => {
      const page = await chrome.openPage({ ...SCREENS[0], reducedMotion })
      const circled = async (when) => {
        await page.until(settled, { what: `take 1 at rest ${when}` }, '1')
        await new Promise((resolve) => setTimeout(resolve, 1200))
        const red = await pencil(page)
        ensure(red > 600, `no red circle ${when}: ${red} red points`)
      }
      await page.go(web.url)
      await page.until(settled, { what: 'take 4 at rest' }, '4')
      const none = await pencil(page)
      ensure(none < 200, `${none} red points before going back`)
      await page.evaluate(() => document.querySelector('#go-back').click())
      await circled('after going back')
      await page.evaluate(() => document.querySelector('#takes button').click())
      await circled('after choosing it in the list')
      if (!reducedMotion) {
        const { x, y, width, height } = await page.evaluate(gateBox)
        await page.mouse('mousePressed', x + width / 2, y + height / 2)
        await page.mouse('mouseReleased', x + width / 2, y + height / 2)
        await circled('after choosing it on the film')
        await page.evaluate(() => { document.querySelector('#go-back').click(); document.querySelector('#takes button').click() })
        await circled('after changing course on the way to the bad one')
      }
      own(page)
      await page.close()
    })
  }

  for (const screen of SCREENS) {
    await check(`${screen.name}: reduced motion tells the story with still frames`, async () => {
      const page = await chrome.openPage({ ...screen, reducedMotion: true })
      await page.go(web.url)
      await stills(page, screen)
      ensure(!page.seen.requests.some((url) => url.includes('film')), 'the 3D code was loaded')
      await page.close()
    })
  }

  await check('without scripts the seven takes and the way to start are still there', async () => {
    const page = await chrome.openPage({ ...SCREENS[1], script: false })
    await page.go(web.url)
    const { root } = await page.call('DOM.getDocument', { depth: -1 })
    const { nodeIds } = await page.call('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '#takes img' })
    expect(nodeIds.length, 7, 'pictures')
    for (const nodeId of nodeIds) ensure((await page.call('DOM.getBoxModel', { nodeId })).model.width > 60, 'a take is hidden')
    const command = await page.call('DOM.querySelector', { nodeId: root.nodeId, selector: '#start #run' })
    ensure((await page.call('DOM.getBoxModel', { nodeId: command.nodeId })).model.width > 200, 'the command is hidden')
    own(page)
    await page.close()
  })

  await check('it says plainly what it needs, and its commands are the ones to copy', async () => {
    const page = await chrome.openPage(SCREENS[0])
    await page.go(web.url)
    const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '))
    for (const words of ['web pages', 'Chrome', 'Node 22', 'from the moment you start it', 'npm install -g', 'and Git', 'scripted']) ensure(text.includes(words), `"${words}" is not on the page`)
    const commands = await page.evaluate(() => [...document.querySelectorAll('#start code')].map((code) => code.textContent))
    expect(commands.join('\n'), 'npx lastgoodtake demo\nnpm install -g lastgoodtake\nlastgoodtake npm run dev', 'commands')
    const help = execFileSync(process.execPath, [join(site, '../bin/lastgoodtake.js'), '--help'], { encoding: 'utf8' })
    for (const words of ['demo', 'npm run dev']) ensure(help.includes(`lastgoodtake ${words}`), `the tool has no "lastgoodtake ${words}"`)
    for (const words of ['AI-powered', 'the first ', 'the only ', 'revolutionary', 'seamless']) ensure(!text.includes(words), `"${words}" is on the page`)
    const dead = await page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')].filter((link) => !document.querySelector(link.hash)).map((link) => link.hash))
    expect(dead.join(), '', 'links to nowhere')
    await page.close()
  })

  await check('icon, logo and social card exist and are linked', async () => {
    const page = await chrome.openPage(SCREENS[0])
    await page.go(web.url)
    ensure(await page.evaluate(() => document.querySelector('header .logo svg .word').getBoundingClientRect().width > 60), 'the logo is not on the page')
    const home = 'https://romiluz13.github.io/lastgoodtake/'
    const card = await page.evaluate(async (home) => {
      const find = (selector, attribute) => document.querySelector(selector)?.getAttribute(attribute)
      const image = new Image()
      const address = find('meta[property="og:image"]', 'content')
      image.src = address.replace(home, '')
      await image.decode()
      const icon = await fetch(find('link[rel="icon"]', 'href'))
      return { full: address.startsWith(home), size: `${image.naturalWidth}x${image.naturalHeight}`, icon: icon.ok, alt: Boolean(find('meta[property="og:image:alt"]', 'content')), description: Boolean(find('meta[name="description"]', 'content')) }
    }, home)
    expect(JSON.stringify(card), JSON.stringify({ full: true, size: '1200x630', icon: true, alt: true, description: true }), 'card')
    for (const file of ['logo.svg', 'icon.svg', 'social-card.png']) ensure(existsSync(join(site, '../brand', file)), `brand/${file} is missing`)
    await page.close()
  })
} finally {
  await chrome.close()
}

async function stills(page, screen) {
  expect(await page.evaluate(stage), 'stills', 'stage')
  expect(await page.evaluate(shown), '4', 'first take')
  expect(await page.evaluate(headline), 'It looked better three prompts ago.', 'headline')
  const visible = () => {
    const box = document.querySelector('#gate img').getBoundingClientRect()
    return box.width > 200 && box.top >= 0 && box.top < innerHeight
  }
  ensure(await page.evaluate(visible), 'the still frame is not on the first screen')
  const bottom = await page.evaluate(() => document.querySelector('#go-back').getBoundingClientRect().bottom)
  ensure(bottom <= screen.height, `Go back ends at ${bottom}, below the first screen`)
  await explained(page, screen)
  await fits(page, screen.width)
  const bad = await gateColour(page)
  await focus(page, 'go-back')
  await enter(page)
  await page.until(settled, { limit: 400, what: 'an immediate cut to take 1' }, '1')
  await page.evaluate(() => document.querySelector('#gate img').decode())
  expect(await page.evaluate(headline), 'There it is.', 'headline after going back')
  const good = await gateColour(page)
  ensure(apart(bad, good) > 40, `the still frame looks the same before and after: ${bad} and ${good}`)
  own(page)
}

const blind = await openChrome(['--disable-3d-apis'])
try {
  await check('without WebGL the story is told with still frames', async () => {
    const page = await blind.openPage(SCREENS[0])
    await page.go(web.url)
    await stills(page, SCREENS[0])
    await page.close()
  })
} finally {
  await blind.close()
  web.close()
}

const failed = results.filter((passed) => !passed).length
console.log(failed ? `${failed} of ${results.length} failed` : `all ${results.length} passed`)
process.exitCode = failed ? 1 : 0
