import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LastGoodTakeError } from './errors.js'
import { writeMp4 } from './film/mp4.js'
import { edit } from './film/edit.js'

const FPS = 30
const WIDTH = 1920
const HEIGHT = 1080
// Frames drawn per call, so no single call to the browser runs long.
const BATCH = 45

const asset = (name) => fs.readFileSync(new URL(`../ui/${name}`, import.meta.url))

const page = () => `<!doctype html><meta charset="utf-8"><title>Last Good Take film</title>
<script>${asset('film/pencil.js')}</script>
<script>${asset('film/film.js')}</script>`

// Where a film waits to be watched. It is in Last Good Take's own folder until the person keeps it.
export const filmPath = (store) => path.join(store.dir, 'film.mp4')

/**
 * Makes a short H.264 film of a project's cards. Prompt words reach the browser only with `prompts`.
 */
export async function makeFilm(store, { camera, prompts = false, out = filmPath(store) } = {}) {
  const { roll, steps, prompts: asked } = edit(store.frames(), { fps: FPS })
  if (!roll.length) {
    throw new LastGoodTakeError('no-pictures', 'There are no pictures to make a film from yet. Keep Last Good Take running while you work, then try again.')
  }
  const job = {
    width: WIDTH,
    height: HEIGHT,
    fps: FPS,
    font: asset('fonts/archivo.woff2').toString('base64'),
    roll: roll.map((card) => ({
      id: card.id,
      label: card.number ? `Prompt ${card.number} of ${asked}` : `Frame ${card.id}`,
      // Prompt words are personal, so without the choice they never even reach the browser.
      prompt: prompts ? card.prompt?.replace(/\s+/g, ' ').trim().slice(0, 200) || null : null,
      picture: fs.readFileSync(store.shotPath(card.picture)).toString('base64'),
    })),
    steps,
  }
  const video = await camera.page(page(), async ({ evaluate }) => {
    const { error, videoFrames } = await evaluate(`film.open(${JSON.stringify(job)})`)
    if (error) throw new LastGoodTakeError('no-h264', error)
    const samples = []
    let config
    for (let done = false; !done; ) {
      const batch = await evaluate(`film.render(${BATCH})`)
      config ??= batch.config
      for (const [data, key] of batch.chunks) samples.push({ data: Buffer.from(data, 'base64'), key })
      done = batch.done
    }
    return { samples, config, videoFrames }
  })
  const { samples, config, videoFrames } = video
  if (!config?.codec.startsWith('avc1.') || samples.length !== videoFrames) {
    throw new LastGoodTakeError('no-h264', 'The browser did not return H.264 video, so no film was made.')
  }
  const description = Buffer.from(config.description, 'base64')
  // Whole or not at all: a player or a save must never meet half a film.
  const half = `${out}.${randomUUID()}.part`
  try {
    fs.writeFileSync(half, writeMp4({ samples, description, colour: config.colour, width: WIDTH, height: HEIGHT, fps: FPS }), { mode: 0o600 })
    fs.renameSync(half, out)
  } finally {
    fs.rmSync(half, { force: true })
  }
  return { path: out, seconds: videoFrames / FPS, width: WIDTH, height: HEIGHT, codec: config.codec }
}

// Opens the film in the computer's own player.
export function watchFilm(file) {
  execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [file], () => {})
}

/**
 * Copies the watched film to `wanted`, or to the downloads folder under a free name. Never writes over a file.
 */
export function keepFilm(store, wanted) {
  const film = filmPath(store)
  if (!fs.existsSync(film)) throw new LastGoodTakeError('no-film', 'Make a film first: lastgoodtake film')
  const copy = (to) => {
    fs.copyFileSync(film, to, fs.constants.COPYFILE_EXCL)
    return to
  }
  if (wanted) {
    try {
      return copy(path.resolve(wanted))
    } catch (error) {
      if (error.code === 'EEXIST') throw new LastGoodTakeError('exists', `${wanted} already exists, and Last Good Take does not write over files.`)
      throw new LastGoodTakeError('not-saved', `The film could not be saved as ${wanted} (${error.code}).`)
    }
  }
  const downloads = path.join(os.homedir(), 'Downloads')
  const folder = fs.existsSync(downloads) ? downloads : os.homedir()
  const name = `lastgoodtake-${path.basename(store.root)}`
  for (let number = 1; ; number++) {
    try {
      return copy(path.join(folder, `${name}${number > 1 ? `-${number}` : ''}.mp4`))
    } catch (error) {
      if (error.code !== 'EEXIST') throw new LastGoodTakeError('not-saved', `The film could not be saved in ${folder} (${error.code}).`)
    }
  }
}
