import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LastGoodTakeError } from './errors.js'
import { openBack } from './store/back.js'
import { openFrames } from './store/frames.js'
import { openRepo } from './store/git.js'
import { findRoot } from './store/list.js'
import { takeLock } from './store/lock.js'

function sizeOf(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .reduce((sum, entry) => sum + (fs.lstatSync(path.join(entry.parentPath, entry.name), { throwIfNoEntry: false })?.size ?? 0), 0)
}

// The real path of a folder that may not exist yet: on a Mac, /tmp is a link to /private/tmp.
function realPath(folder) {
  if (fs.existsSync(folder)) return fs.realpathSync.native(folder)
  return path.join(realPath(path.dirname(folder)), path.basename(folder))
}

/**
 * Opens the store of one project and holds its lock until `close()`.
 *
 * Everything that reads or moves the project's files returns a promise, and runs one at a time in the
 * order asked. `frames`, `unfinished`, `shotPath`, `fullPath` and `size` answer at once.
 * `onProgress(done, total)` is called while files are read.
 * `onStep(name, path)` is awaited at every named step of going back; tests use it to inject faults.
 */
export async function openStore(folder, { home, now = Date.now, onProgress, onStep } = {}) {
  const root = await findRoot(folder)
  home = realPath(path.resolve(home ?? (process.env.LASTGOODTAKE_HOME || path.join(os.homedir(), '.lastgoodtake'))))
  if ((home + path.sep).startsWith(root + path.sep)) {
    throw new LastGoodTakeError('home-inside', `Last Good Take would save itself: its folder ${home} is inside ${root}. Set LASTGOODTAKE_HOME to a folder outside the project.`)
  }
  const label = path.basename(root).replace(/[^\w.-]+/g, '-')
  const dir = path.join(home, `${label}-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const release = await takeLock(path.join(dir, 'lock'), root)

  let frames
  let back
  try {
    const repo = openRepo(path.join(dir, 'repo.git'))
    frames = await openFrames({ root, dir, repo, now, onProgress })
    back = openBack({ root, dir, repo, frames, now, onStep })
  } catch (error) {
    release()
    throw error
  }

  let closed = false
  let queue = Promise.resolve()
  const inTurn = (task) => (...args) => {
    const result = queue.then(() => {
      if (closed) throw new LastGoodTakeError('closed', 'This project is closed in Last Good Take. Open it again first.')
      return task(...args)
    })
    queue = result.catch(() => {})
    return result
  }

  return {
    root,
    dir,
    frames: frames.list,
    shotPath: frames.shotPath,
    fullPath: frames.fullPath,
    unfinished: back.unfinished,
    size: () => sizeOf(dir),
    save: inTurn(async (meta = {}) => {
      back.refuseHalfway()
      return (await frames.take(meta)).frame
    }),
    attachShot: inTurn(async (id, bytes, state, details) => frames.attachShot(id, bytes, state, details)),
    // `newest` is when a saved file was last written, in milliseconds.
    look: inTurn(async () => {
      const { tree, newest } = await frames.look()
      return { tree, newest }
    }),
    treeNow: inTurn(async () => (await frames.look()).tree),
    plan: inTurn(back.plan),
    goBack: inTurn(back.goBack),
    resolve: inTurn(back.resolve),
    forget: inTurn(async () => {
      back.refuseHalfway()
      closed = true
      fs.rmSync(dir, { recursive: true, force: true })
    }),
    async close() {
      await queue
      if (!closed) release()
      closed = true
    },
  }
}
