import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { gitProject, open, write } from './store-helpers.js'
import { findChrome, openCamera } from '../src/camera.js'
import { makeFilm } from '../src/film.js'
import { serve } from './fixtures/web.js'

const COLOURS = { red: '#d00000', green: '#00a800', blue: '#0028d0' }

let camera
const pictures = {}
before(async () => {
  camera = await openCamera({ chrome: findChrome() })
  const site = await serve(Object.fromEntries(Object.entries(COLOURS).map(([name, colour]) => [`/${name}`, `<body style="background:${colour}">`])))
  try {
    for (const name of Object.keys(COLOURS)) pictures[name] = (await camera.shoot(site.url + name, { width: 1280, height: 800 })).image
  } finally {
    await site.close()
  }
})
after(() => camera?.close())

// A real store, one frame per entry. An entry without a colour leaves the files as they were.
async function record(t, entries) {
  const root = gitProject()
  const store = await open(t, root)
  for (const [number, { colour, prompt = `make it ${colour}`, promptId = `p${number}`, shot = true }] of entries.entries()) {
    if (colour) write(root, { 'index.html': `<!-- ${number} --><body style="background:${COLOURS[colour]}">` })
    const frame = await store.save({ prompt, promptId, agent: 'claude' })
    if (shot && colour) await store.attachShot(frame.id, pictures[colour], 'ok')
  }
  return store
}

const project = (t, cards) => record(t, cards.map(([colour, prompt]) => ({ colour, prompt })))

// Goes back and photographs what came back, as Last Good Take does. Returns the before frame.
async function goTo(store, id, colour) {
  const { before, frame } = await store.goBack(id, (await store.plan(id)).digest)
  await store.attachShot(frame.id, pictures[colour], 'ok')
  return before
}

// The frames of one film that carry words under the strip which another film never shows.
function newWords(film, seen) {
  // Only the line on the left: the right side holds the name, which grows into a sentence at the end.
  const words = (frame) => Buffer.concat(Array.from({ length: SMALL.height - 95 }, (_, row) => frame.subarray((95 + row) * SMALL.width * 3, ((95 + row) * SMALL.width + 100) * 3)))
  const unlike = (one, other) => words(one).reduce((count, value, at) => count + (Math.abs(value - words(other)[at]) > 60 ? 1 : 0), 0)
  return film.filter((frame) => seen.every((other) => unlike(frame, other) > 25)).length
}

const film = (store, options) => makeFilm(store, { camera, out: path.join(store.dir, 'film.mp4'), ...options })

// The decoded video at a tenth of its size, as raw RGB frames.
const SMALL = { width: 192, height: 108 }
function decode(file, fps) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `fps=${fps},scale=${SMALL.width}:${SMALL.height}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 28 })
  const size = SMALL.width * SMALL.height * 3
  return Array.from({ length: raw.length / size }, (_, index) => raw.subarray(index * size, (index + 1) * size))
}

// Which picture stands in the gate, or null while it is moving, still a negative, or covered.
function inGate(frame) {
  const at = (Math.round(SMALL.height * 0.46) * SMALL.width + SMALL.width / 2) * 3
  const [r, g, b] = frame.subarray(at, at + 3)
  if (r > 150 && g < 50 && b < 50) return 'red'
  if (g > 120 && r < 50 && b < 50) return 'green'
  if (b > 150 && r < 50 && g < 90) return 'blue'
  return null
}

const inTurn = (names) => names.filter((name, index) => name && name !== names[index - 1])

function runs(names) {
  const found = []
  for (const name of names) {
    if (found.at(-1)?.name === name) found.at(-1).length++
    else found.push({ name, length: 1 })
  }
  return found
}

const withoutFfmpeg = spawnSync('ffprobe', ['-version']).error || spawnSync('ffmpeg', ['-version']).error ? 'ffmpeg is not installed' : false

const probe = (file) =>
  JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,duration', '-of', 'json', file]).toString()).streams[0]

describe('the film', { timeout: 600_000, skip: withoutFfmpeg }, () => {
  test('the cards of a project become an H.264 film of the size and length it reports', async (t) => {
    const store = await project(t, [['red'], ['green'], ['blue']])
    const made = await film(store)
    assert.equal(made.path, path.join(store.dir, 'film.mp4'))
    assert.match(made.codec, /^avc1\./)
    assert.deepEqual([made.width, made.height], [1920, 1080])
    assert.ok(made.seconds > 3 && made.seconds <= 30, `${made.seconds} s`)
    const seen = probe(made.path)
    assert.equal(seen.codec_name, 'h264')
    assert.deepEqual([seen.width, seen.height], [1920, 1080])
    assert.ok(Math.abs(Number(seen.duration) - made.seconds) < 0.05, `ffprobe says ${seen.duration} s`)
    assert.equal(seen.r_frame_rate, '30/1')
    assert.equal(seen.avg_frame_rate, '30/1')
    assert.equal(Number(seen.nb_frames), Math.round(made.seconds * 30))
  })

  test('going back runs the strip backwards past every card in between', async (t) => {
    const store = await project(t, [['red'], ['green'], ['blue']])
    await goTo(store, 1, 'red')
    const made = await film(store)
    const seen = inTurn(decode(made.path, 30).map(inGate))
    assert.deepEqual(seen, ['red', 'green', 'blue', 'green', 'red'])
  })

  test('going back to the before frame winds the strip forward again, with no new words', async (t) => {
    const store = await project(t, [['red'], ['green'], ['blue']])
    const before = await goTo(store, 1, 'red')
    const once = decode((await film(store)).path, 10)
    await goTo(store, before.id, 'blue')
    const twice = decode((await film(store)).path, 10)
    assert.deepEqual(inTurn(twice.map(inGate)).slice(-3), ['red', 'green', 'blue'])
    assert.equal(newWords(twice, once), 0)
  })

  test('going back to a frame between two cards ends on the picture that came back', async (t) => {
    const store = await record(t, [{ colour: 'red' }, { colour: 'green', promptId: 'same' }, { colour: 'blue', promptId: 'same' }])
    await goTo(store, 2, 'green')
    assert.deepEqual(inTurn(decode((await film(store)).path, 30).map(inGate)), ['red', 'green', 'blue', 'green'])
  })

  test('going back to a frame that was never photographed shows the picture taken on return', async (t) => {
    const store = await record(t, [{ colour: 'red' }, { colour: 'green', shot: false }, { colour: 'blue' }])
    await goTo(store, 2, 'green')
    assert.deepEqual(inTurn(decode((await film(store)).path, 30).map(inGate)), ['red', 'green', 'blue', 'green'])
  })

  test('the words count prompts, not cards', async (t) => {
    const three = await project(t, [['red'], ['green'], ['blue']])
    await goTo(three, 1, 'red')
    const seen = decode((await film(three)).path, 10)
    // The second prompt changed nothing, so it has no card, and still counts.
    const quiet = await record(t, [{ colour: 'red' }, { prompt: 'why?' }, { colour: 'blue' }])
    await goTo(quiet, 1, 'red')
    assert.equal(newWords(decode((await film(quiet)).path, 10), seen), 0)
    // The frame taken at the start belongs to no prompt, so the first prompt is still the first.
    const started = await record(t, [{ colour: 'red', prompt: null, promptId: null }, { colour: 'green', promptId: 'first' }])
    const first = await record(t, [{ colour: 'red' }])
    const lastOf = async (store) => decode((await film(store)).path, 10).at(-1)
    assert.equal(newWords([await lastOf(started)], [await lastOf(first)]), 0)
  })

  test('prompt words are on screen only when chosen', async (t) => {
    const tell = async (words, options) => {
      const store = await project(t, [['red', words], ['green', words]])
      return decode((await film(store, options)).path, 2)
    }
    const apart = (one, other) => Math.max(...one.map((frame, index) => frame.reduce((count, value, at) => count + (Math.abs(value - other[index][at]) > 60 ? 1 : 0), 0)))
    const [hidden, secret] = [await tell('MMMMMMMMMMMMMMMM'), await tell('IIII WWWW 0000 ....')]
    assert.equal(apart(hidden, secret), 0, 'hidden prompts left a trace on screen')
    const [shown, other] = [await tell('MMMMMMMMMMMMMMMM', { prompts: true }), await tell('IIII WWWW 0000 ....', { prompts: true })]
    assert.ok(apart(shown, other) > 100, `chosen prompts changed only ${apart(shown, other)} values`)
  })

  test('a long project still makes a film of 30 s at most, and goes back at its end', async (t) => {
    const store = await project(t, [['red'], ...Array.from({ length: 60 }, (_, index) => [index % 2 ? 'blue' : 'green'])])
    await goTo(store, 1, 'red')
    const made = await film(store)
    assert.ok(made.seconds <= 30, `${made.seconds} s`)
    assert.ok(Number(probe(made.path).duration) <= 30)
    const names = decode(made.path, 30).map(inGate)
    assert.deepEqual([names[0], names.at(-1)], ['red', 'red'])
    // Cards are dropped from the middle before any is shown too briefly to see.
    const stands = runs(names).filter(({ name, length }) => name && length >= 8).length
    assert.ok(stands >= 30 && stands <= 42, `${stands} pictures stood still long enough to see`)
  })

  test('a project without a picture is refused in plain words', async (t) => {
    const root = gitProject()
    const store = await open(t, root)
    write(root, { 'index.html': 'nothing to see' })
    await store.save({ prompt: 'start', promptId: 'p1' })
    await assert.rejects(film(store), { name: 'LastGoodTakeError', code: 'no-pictures', message: /no pictures/i })
  })
})

describe('lastgoodtake film', { timeout: 600_000, skip: withoutFfmpeg }, () => {
  const bin = fileURLToPath(new URL('../bin/lastgoodtake.js', import.meta.url))
  const run = (store, ...args) =>
    spawnSync(process.execPath, [bin, 'film', ...args], { cwd: store.root, env: { ...process.env, LASTGOODTAKE_HOME: path.dirname(store.dir) }, encoding: 'utf8', timeout: 240_000 })

  test('makes the film to watch first, and saves it only when asked, never over another file', async (t) => {
    const store = await project(t, [['red'], ['green']])
    await store.close()
    // store-helpers has moved HOME to a temporary folder, so nothing of the person's is near.
    const downloads = path.join(process.env.HOME, 'Downloads')
    fs.mkdirSync(downloads, { recursive: true })

    const early = run(store, '--save')
    assert.equal(early.status, 1)
    assert.match(early.stderr, /Make a film first: lastgoodtake film/)

    const made = run(store)
    assert.equal(made.status, 0, made.stderr)
    const preview = path.join(store.dir, 'film.mp4')
    assert.ok(made.stdout.includes(preview), made.stdout)
    assert.match(made.stdout, /prompts are not in it/i)
    assert.match(made.stdout, /Nothing is saved yet/)
    assert.equal(probe(preview).codec_name, 'h264')
    assert.deepEqual(fs.readdirSync(downloads), [])

    assert.equal(run(store, '--save').status, 0)
    const first = path.join(downloads, 'lastgoodtake-project.mp4')
    assert.deepEqual(fs.readFileSync(first), fs.readFileSync(preview))
    fs.writeFileSync(first, 'mine now')
    assert.equal(run(store, '--save').status, 0)
    assert.deepEqual(fs.readdirSync(downloads).sort(), ['lastgoodtake-project-2.mp4', 'lastgoodtake-project.mp4'])
    assert.equal(fs.readFileSync(first, 'utf8'), 'mine now')

    const onto = run(store, '--save', first)
    assert.equal(onto.status, 1)
    assert.match(onto.stderr, /already exists/)
    assert.equal(fs.readFileSync(first, 'utf8'), 'mine now')

    assert.equal(run(store, '--loud').status, 1)
    assert.equal(run(store, '--save', '--prompts').status, 1)
    assert.equal(fs.existsSync(path.join(store.root, '--prompts')), false)
  })
})
