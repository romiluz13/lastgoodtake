import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { outline, pencilLoop } from '../../brand/pencil.js'
import { takes } from '../takes/takes.js'

const site = fileURLToPath(new URL('../', import.meta.url))
const THREE = join(site, '../node_modules/three')
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

export async function build(out) {
  const { version } = JSON.parse(await readFile(join(THREE, 'package.json'), 'utf8').catch(() => { throw new Error('First run: npm install --no-save three@0.188.0') }))
  if (version !== '0.188.0') throw new Error(`This page is made with three 0.188.0, and ${THREE} holds ${version}`)
  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })

  const items = takes.map(({ prompt, alt }, index) => `      <li><button data-take="${index + 1}"><img src="take-${index + 1}.webp" width="1200" height="800" loading="lazy" alt="${escape(alt)}"><span class="number">${index + 1}</span> <span class="words">${prompt}</span></button></li>`)
  const page = (await readFile(join(site, 'src/index.html'), 'utf8'))
    .replace('{{logo}}', (await readFile(join(site, '../brand/logo.svg'), 'utf8')).trim().replace(' role="img" aria-label="Last Good Take"', ' aria-hidden="true"'))
    .replace('{{alt4}}', escape(takes[3].alt))
    .replace('{{prompt4}}', takes[3].prompt)
    .replace('{{prompt5}}', takes[4].prompt)
    .replaceAll('{{ring}}', `<svg viewBox="0 0 100 80" aria-hidden="true"><path fill="#DE2A1B" d="${outline(pencilLoop({ cx: 50, cy: 40, rx: 49, ry: 36, width: 1.5 }))}"/></svg>`)
    .replace('{{takes}}', items.join('\n'))
  await writeFile(join(out, 'index.html'), page)

  const copies = [
    ['src/style.css', 'style.css'], ['fonts/archivo.woff2', 'archivo.woff2'], ['fonts/ARCHIVO-LICENSE', 'ARCHIVO-LICENSE'], ['vendor/THREE-LICENSE', 'THREE-LICENSE'],
    ['../brand/icon.svg', 'icon.svg'], ['../brand/icon.png', 'icon.png'], ['../brand/social-card.png', 'social-card.png'],
    ...takes.map((_, index) => [`src/pictures/take-${index + 1}.webp`, `take-${index + 1}.webp`]),
  ]
  for (const [from, to] of copies) await copyFile(join(site, from), join(out, to))
  await bundle('main.js', out)
  await bundle('film.js', out)
}

async function bundle(name, out) {
  const script = `const made = await Bun.build({
    entrypoints: [${JSON.stringify(join(site, 'src', name))}], outdir: ${JSON.stringify(out)}, minify: true, target: 'browser', external: ['./film.js'],
    plugins: [{ name: 'three', setup(build) { build.onResolve({ filter: /^three$/ }, () => ({ path: ${JSON.stringify(join(THREE, 'build/three.module.js'))} })) } }],
  }); if (!made.success) { console.error(made.logs.join('\\n')); process.exit(1) }`
  const { status, stderr } = spawnSync('bun', ['-e', script], { encoding: 'utf8' })
  if (status !== 0) throw new Error(stderr || 'bun could not be started')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await build(join(site, 'dist'))
