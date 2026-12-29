// Remakes the pictures of the README and the launch film from one real run of `lastgoodtake demo`. Run: node media/make.js
// Needs ffmpeg, img2webp and cwebp (the WebP tools). None of this is in the published package.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { visit } from '../test/browser.js'
import { until } from '../test/sheet-helpers.js'

const at = (name) => new URL(name, import.meta.url).pathname
const FIRST = 'A page for our lamp.'
const HERO_FPS = 15
// Seconds into the film: each prompt's page, and the moment its line has been read and the strip runs back.
const MOMENTS = [0.6, 2.4, 7.2, 12.2]
const RUNS_BACK = 7.7

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-media-'))
const temp = (...names) => path.join(folder, ...names)
const run = (command, args) => execFileSync(command, args, { stdio: ['ignore', 'pipe', 'inherit'], timeout: 300_000 })
const ffmpeg = (...args) => run('ffmpeg', ['-v', 'error', '-y', ...args])

// Headless Chrome shows no pointer, so the recording gets one, where the real press lands.
const POINTER = `(() => {
  const pointer = document.createElement('div')
  pointer.id = 'pointer'
  Object.assign(pointer.style, { position: 'fixed', zIndex: 99, left: '0', top: '0', width: '30px', height: '42px', pointerEvents: 'none',
    background: '#fff', clipPath: 'polygon(0 0, 0 78%, 25% 61%, 43% 100%, 62% 92%, 45% 55%, 78% 55%)' })
  const inside = document.createElement('div')
  Object.assign(inside.style, { position: 'absolute', inset: '0', background: '#191512', clipPath: 'polygon(6% 9%, 6% 69%, 27% 54%, 46% 92%, 54% 88%, 36% 50%, 63% 50%)' })
  pointer.append(inside)
  document.body.append(pointer)
  pointer.style.transform = 'translate(840px, 700px)'
})()`

// Chrome refuses a picture for a moment while the window changes size or the page moves on.
async function shoot(person, options) {
  for (let left = 20; ; left -= 1) {
    try {
      return Buffer.from((await person.send('Page.captureScreenshot', options)).data, 'base64')
    } catch (error) {
      if (!left) throw error
      await wait(50)
    }
  }
}

async function record(person) {
  const shots = []
  let going = true
  const loop = (async () => {
    while (going) {
      const data = await shoot(person, { format: 'jpeg', quality: 94 })
      shots.push({ time: Date.now(), data })
    }
  })()
  loop.catch(() => {})
  return async () => {
    going = false
    await loop
    fs.mkdirSync(temp('screen'))
    const lines = shots.map(({ time, data }, index) => {
      fs.writeFileSync(temp('screen', `${index}.jpg`), data)
      const next = shots[index + 1]?.time ?? time + 100
      return `file 'screen/${index}.jpg'\nduration ${(next - time) / 1000}`
    })
    fs.writeFileSync(temp('screen.txt'), `${lines.join('\n')}\nfile 'screen/${shots.length - 1}.jpg'\n`)
  }
}

async function pressSlowly(person, words) {
  const { x, y } = await person.point(words)
  await person.evaluate(`document.getElementById('pointer').animate({ transform: 'translate(${x}px, ${y}px)' }, { duration: 650, easing: 'ease-in-out', fill: 'forwards' }).finished.then(() => true)`)
  await wait(250)
  await person.click(words)
}

async function playDemo() {
  const demo = spawn(process.execPath, [at('../bin/lastgoodtake.js'), 'demo', '--no-open'], {
    env: { ...process.env, LASTGOODTAKE_HOME: temp('home') }, stdio: ['ignore', 'pipe', 'inherit'],
  })
  let said = ''
  demo.stdout.on('data', (chunk) => { said += chunk })
  const ended = new Promise((done) => demo.once('exit', done))
  const says = (what) => until(`the demo to say ${what}`, () => said.match(what), 120_000)
  try {
    const [, sheet] = await says(/Contact sheet: (\S+)/)
    await says(/Your turn\. The page/)
    await visit(sheet, async (person) => {
      const size = (width, height, deviceScaleFactor) => person.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })
      const picture = async (name) => {
        await wait(900)
        fs.writeFileSync(temp(`${name}.png`), await shoot(person, { format: 'png' }))
      }
      await person.pictures(4)
      await size(1000, 1024, 1.68)
      await picture('contact-sheet')
      await size(1000, 700, 1.68)
      await person.click(FIRST)
      await person.sees('1 file will go back to how it was')
      await picture('compare')
      await person.click('All cards')

      // At any other scale, presses land in the wrong place while pictures are being taken.
      await size(1690, 950, 1)
      await person.evaluate(POINTER)
      await wait(900)
      const stop = await record(person)
      await wait(900)
      await pressSlowly(person, FIRST)
      await person.sees('1 file will go back to how it was')
      await wait(1500)
      await pressSlowly(person, 'Go back to this one')
      await person.sees('You are back at')
      await wait(2200)
      await stop()
      await person.sees('The page looks as it did in frame 1.', 60_000)

      await person.click('Make a film')
      await person.click('Show my prompts in the film')
      await person.click('Make the film')
      await until('the film', () => person.evaluate(`document.getElementById('film-video').readyState >= 2`), 180_000)
    })
    const film = await fetch(`${sheet}film.mp4`, { signal: AbortSignal.timeout(30_000) })
    fs.writeFileSync(temp('film.mp4'), Buffer.from(await film.arrayBuffer()))
  } finally {
    demo.kill('SIGINT')
    await Promise.race([ended, wait(30_000)])
  }
}

function makeStills() {
  run('cwebp', ['-quiet', '-q', '88', '-m', '6', temp('contact-sheet.png'), '-o', at('contact-sheet.webp')])
  // Cut below the button, or the window's edge would run through a line of text.
  run('cwebp', ['-quiet', '-q', '88', '-m', '6', '-crop', '0', '0', '1680', '1164', temp('compare.png'), '-o', at('compare.webp')])
  // Four moments of the film side by side, for readers who turned motion off.
  MOMENTS.forEach((moment, index) => ffmpeg('-ss', String(moment), '-i', temp('film.mp4'), '-frames:v', '1', temp(`moment-${index}.png`)))
  ffmpeg(...MOMENTS.flatMap((moment, index) => ['-i', temp(`moment-${index}.png`)]), '-filter_complex',
    `${MOMENTS.map((moment, index) => `[${index}]scale=836:470:flags=lanczos,setsar=1[m${index}]`).join(';')};[m0][m1][m2][m3]xstack=inputs=4:layout=0_0|w0+8_0|0_h0+8|w0+8_h0+8:fill=0xE6EFF2`,
    temp('still.png'))
  run('cwebp', ['-quiet', '-q', '88', '-m', '6', temp('still.png'), '-o', at('hero-still.webp')])
}

// The film as an image that plays in place. It rests on its last picture, and opens on it too, because some readers see only one.
function makeHero() {
  fs.mkdirSync(temp('hero'))
  // Pictures that hardly differ from the last one are dropped, and the last one stays on for longer.
  ffmpeg('-i', temp('film.mp4'), '-vf', `fps=${HERO_FPS},scale=960:540:flags=lanczos,mpdecimate=hi=64*8:lo=64*3:frac=0.1`, '-fps_mode', 'passthrough', '-frame_pts', '1', temp('hero', '%d.png'))
  const times = fs.readdirSync(temp('hero')).map((name) => parseInt(name, 10)).sort((a, b) => a - b)
  const show = (time, milliseconds) => ['-d', String(Math.round(milliseconds)), temp('hero', `${time}.png`)]
  const last = times.at(-1)
  const pictures = times.flatMap((time, index) => show(time, time === last ? 3000 : ((times[index + 1] - time) * 1000) / HERO_FPS))
  run('img2webp', ['-loop', '3', '-lossy', '-q', '62', '-m', '6', ...show(last, 1600), ...pictures, '-o', at('hero.webp')])
}

// The film, with the real contact sheet cut in between "It looked better three prompts ago." and going back.
function makeLaunchFilm() {
  fs.mkdirSync(at('../docs/launch'), { recursive: true })
  const look = 'fps=30,scale=1920:1080:flags=lanczos,setsar=1,format=yuv420p,setpts=PTS-STARTPTS'
  ffmpeg('-i', temp('film.mp4'), '-f', 'concat', '-safe', '0', '-i', temp('screen.txt'), '-filter_complex',
    `[0]split[a][b];[a]trim=0:${RUNS_BACK},${look}[start];[1]${look}[sheet];[b]trim=${RUNS_BACK},${look}[end];[start][sheet][end]concat=n=3`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '19', '-movflags', '+faststart', '-an', at('../docs/launch/lastgoodtake.mp4'))
}

await playDemo()
makeStills()
makeHero()
makeLaunchFilm()
fs.rmSync(folder, { recursive: true, force: true })
process.exit()
