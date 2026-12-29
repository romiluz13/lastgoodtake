import fs from 'node:fs'
import path from 'node:path'
import { LastGoodTakeError } from '../errors.js'
import { readJson, writeJson } from './files.js'
import { readPosition } from './position.js'
import { scan } from './scan.js'

const BATCH_BYTES = 32 * 1024 * 1024
const STATES = ['ok', 'same', 'broken', 'moving', 'nopicture']

// A project may well hold a file named `constructor`.
function permOf(frame, name, mode) {
  if (Object.hasOwn(frame.modes, name)) return frame.modes[name]
  return mode === '100755' ? 0o755 : 0o644
}

export async function openFrames({ root, dir, repo, now, onProgress }) {
  const at = (...parts) => path.join(dir, ...parts)
  for (const name of ['frames', 'shots']) fs.mkdirSync(at(name), { recursive: true, mode: 0o700 })
  if (!fs.existsSync(at('project.json'))) {
    await repo.create()
    writeJson(at('project.json'), { root })
  }
  const frames = fs
    .readdirSync(at('frames'))
    .filter((name) => /^\d+\.json$/.test(name))
    .map((name) => readJson(at('frames', name)))
    .sort((a, b) => a.id - b.id)
  // Only files whose bytes are in the store are remembered here.
  let cache = new Map(fs.existsSync(at('cache.json')) ? readJson(at('cache.json')) : [])

  const shotPath = (id) => at('shots', `${id}.webp`)
  const fullPath = (id) => at('shots', `${id}-full.webp`)

  function find(id) {
    const frame = frames.find((entry) => entry.id === id)
    if (!frame) throw new LastGoodTakeError('no-frame', `There is no frame ${id}.`)
    return frame
  }

  // Going back may bring an older .gitignore, and what Git ignored until then may be a secret.
  const heldBackNow = () => frames.at(-1)?.heldBack ?? []

  async function take(meta) {
    let batch = new Map()
    let held = 0
    let writing = Promise.resolve()
    // One batch is written while the next one is read.
    const flush = async () => {
      const objects = batch
      batch = new Map()
      held = 0
      await writing
      writing = (async () => {
        const missing = await repo.missing([...objects.keys()])
        await repo.write([...missing].map((sha) => objects.get(sha)))
      })()
      writing.catch(() => {})
    }
    const keep = async (sha, bytes, type = 'blob') => {
      batch.set(sha, { type, sha, bytes })
      held += bytes.length
      if (held > BATCH_BYTES) await flush()
    }
    const position = await readPosition(root)
    const heldBack = [...heldBackNow(), ...(meta.heldBack ?? [])]
    const seen = await scan(root, { gitDir: repo.dir, cache, heldBack, onProgress, keep })
    for (const { sha, bytes } of seen.trees) await keep(sha, bytes, 'tree')
    await flush()
    await writing
    const id = (frames.at(-1)?.id ?? 0) + 1
    await repo.hold(id, seen.tree)
    const frame = {
      id,
      at: new Date(now()).toISOString(),
      tree: seen.tree,
      promptId: meta.promptId ?? null,
      prompt: meta.prompt ?? null,
      agent: meta.agent ?? null,
      sessions: meta.sessions ?? 0,
      page: meta.page ?? '/',
      shot: false,
      full: false,
      state: 'nopicture',
      reason: null,
      ...position,
      skipped: seen.skipped,
      ignored: seen.ignored,
      heldBack: seen.heldBack,
      modes: seen.modes,
      back: meta.back ?? null,
    }
    writeJson(at('frames', `${id}.json`), frame)
    frames.push(frame)
    cache = seen.cache
    writeJson(at('cache.json'), [...cache])
    return { frame, seen }
  }

  return {
    find,
    take,
    shotPath,
    fullPath,
    list: () => [...frames],
    look: () => scan(root, { gitDir: repo.dir, cache, heldBack: heldBackNow() }),

    async files(frame) {
      const files = new Map()
      for (const { path: name, mode, sha } of await repo.entries(frame.tree)) {
        if (mode === '120000') files.set(name, { type: 'link', perm: 0, sha })
        else files.set(name, { type: 'file', perm: permOf(frame, name, mode), sha })
      }
      return files
    },

    attachShot(id, bytes, state, { full = null, reason = null, page } = {}) {
      const old = find(id)
      if (!STATES.includes(state)) throw new LastGoodTakeError('usage', `A picture cannot be ${state}.`)
      if (bytes) fs.writeFileSync(shotPath(id), bytes, { mode: 0o600 })
      if (full) fs.writeFileSync(fullPath(id), full, { mode: 0o600 })
      const frame = { ...old, shot: Boolean(bytes), full: Boolean(full), state, reason, page: page ?? old.page }
      // The page that was asked for, when it led to another one.
      if (page && page !== old.page) frame.asked = old.page
      writeJson(at('frames', `${id}.json`), frame)
      frames[frames.indexOf(old)] = frame
      return frame
    },
  }
}
