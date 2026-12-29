import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { openChrome } from '../site/tools/chrome.js'
import { build } from '../site/tools/build.js'
import { serve } from '../site/tools/serve.js'
import { takes } from '../site/takes/takes.js'
import { outlines } from './outlines.js'
import { centreLine, outline, pencilLoop } from './pencil.js'

const INK = '#1C2B33'
const PENCIL = '#DE2A1B'
const save = (name, body) => writeFile(new URL(name, import.meta.url), body)

const chrome = await openChrome()
try {
  const letters = await outlines(chrome, 'Last Good Take', { size: 200, weight: 800, stretch: 66, spacing: -0.012 })
  const good = 'Last '.length
  const [left, right] = [letters[good].x, letters[good + 4].x]
  const wide = Math.ceil(letters.at(-1).x + 96)
  const loop = pencilLoop({ cx: (left + right) / 2 - 2, cy: -68, rx: (right - left) / 2 + 14, ry: 100, width: 11 })
  const logo = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -190 ${wide} 250" role="img" aria-label="Last Good Take">
<defs><mask id="pencil-reveal" maskUnits="userSpaceOnUse" x="-20" y="-200" width="${wide + 40}" height="280"><path class="reveal" pathLength="1" d="${centreLine(loop)}" fill="none" stroke="#fff" stroke-width="30" stroke-linecap="round"/></mask></defs>
<path class="word" fill="${INK}" d="${letters.map(({ d }) => d).join('')}"/>
<path class="pencil" fill="${PENCIL}" mask="url(#pencil-reveal)" d="${outline(loop)}"/>
</svg>
`
  await save('logo.svg', logo)

  const holes = [11, 42, 73, 104].flatMap((x) => [7, 108].map((y) => `<rect x="${x}" y="${y}" width="14" height="13" rx="3.5"/>`)).join('')
  const ring = pencilLoop({ cx: 64, cy: 64, rx: 42, ry: 26, width: 7.5, spread: 0.36 })
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="Last Good Take">
<rect width="128" height="128" rx="14" fill="#191512"/>
<g fill="#E6EFF2">${holes}</g>
<rect x="7" y="27" width="114" height="74" rx="4" fill="#F7FBFC"/>
<path fill="${PENCIL}" d="${outline(ring, 0.12)}"/>
</svg>
`
  await save('icon.svg', icon)

  const page = await chrome.openPage({ width: 512, height: 512 })
  await page.evaluate((svg) => { document.body.innerHTML = svg; document.body.style.margin = 0; document.querySelector('svg').style.cssText = 'display:block;width:512px' }, icon)
  await page.call('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
  await save('icon.png', await page.picture())

  const dist = fileURLToPath(new URL('../site/dist', import.meta.url))
  await build(dist)
  const web = await serve(dist)
  const card = await chrome.openPage({ width: 1200, height: 630, reducedMotion: true })
  await card.go(web.url)
  await card.evaluate(async (prompts) => {
    const logo = document.querySelector('.logo').innerHTML
    document.documentElement.dataset.live = ''
    document.body.innerHTML = `<style>
      body { width: 1200px; height: 630px; overflow: hidden; background: radial-gradient(900px 640px at 56% 40%, var(--glass), var(--table) 55%, var(--edge) 125%) }
      h1 { position: absolute; left: 52px; bottom: 40px; font-size: 92px; min-height: 0; display: block }
      .logo { position: absolute; right: 52px; bottom: 34px } .logo svg { height: 92px } .reveal { stroke-dashoffset: 1.02 }
    </style><div id="stage"></div><div id="gate"></div><h1>It looked better<br>three prompts ago.</h1><div class="logo">${logo}</div>`
    const { openFilm } = await import('./film.js')
    const film = await openFilm({ holder: document.querySelector('#stage'), gate: document.querySelector('#gate'), prompts })
    await film.show(4, { shot: 4, back: true })
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }, takes.map(({ prompt }) => prompt))
  await save('social-card.png', await card.picture())
  web.close()
  await build(dist)
} finally {
  await chrome.close()
}
