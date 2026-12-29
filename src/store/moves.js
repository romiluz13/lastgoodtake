import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { absent, lstat } from './files.js'
import { readEntry } from './scan.js'

// Rule for every move here: bytes are moved, never overwritten or deleted. A file leaves the
// project by `rename` to a name nobody uses; it enters by `link`, which fails if the place is taken.

const COPY_ATTEMPTS = 5

const depth = (name) => name.split('/').length
const deepestFirst = (a, b) => depth(b) - depth(a) || (a < b ? -1 : 1)
export const fold = (name) => name.normalize('NFC').toLowerCase()

export function parents(name) {
  const list = []
  for (let at = name.lastIndexOf('/'); at > 0; at = name.lastIndexOf('/', at - 1)) list.push(name.slice(0, at))
  return list
}

// Two names for one file: a kill came after the file was put in and before its other name was removed.
export function sameFile(a, b) {
  const [first, second] = [lstat(a), lstat(b)]
  return Boolean(first?.isFile() && second && first.ino === second.ino && first.dev === second.dev)
}

export class NewWork extends Error {
  constructor(name, why) {
    super(why)
    this.path = name
  }
}

// `was` and `goal` are the two versions Last Good Take knows: { type, perm, sha } or null.
// The permissions only tell the two apart when their contents are equal.
function isVersion(entry, version, rival) {
  if (!entry || !version) return !entry && !version
  if (entry.type !== version.type || entry.sha !== version.sha) return false
  const twins = rival && rival.type === version.type && rival.sha === version.sha
  return !twins || entry.perm === version.perm
}

export function prepareFolder(base) {
  for (const name of ['', 'new', 'old', 'out']) fs.mkdirSync(path.join(base, name), { recursive: true, mode: 0o700 })
}

// Clears a folder that holds no moved files: `new` has only copies from the store.
export function discardFolder(base) {
  fs.rmSync(path.join(base, 'new'), { recursive: true, force: true })
  for (const name of ['old', 'out', '']) removeIfEmpty(path.join(base, name))
}

export function removeIfEmpty(folder) {
  try {
    fs.rmdirSync(folder)
    return true
  } catch (error) {
    if (absent(error) || error.code === 'ENOTEMPTY' || error.code === 'EEXIST') return false
    throw error
  }
}

export function writeVersion(file, version, bytes) {
  if (version.type === 'link') return fs.symlinkSync(bytes, file)
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
  fs.chmodSync(file, version.perm)
}

function freeName(folder, index) {
  for (let n = 0; ; n += 1) {
    const file = path.join(folder, n ? `${index}.${n}` : String(index))
    if (!lstat(file)) return file
  }
}

/**
 * Carries the project to the goal (`forward`) or back to how it was.
 * `strict` stops at the first sign of new work; otherwise new work is left in place and listed.
 * It looks only at what is on disk, so it can be run again after a stop at any point.
 */
export async function carry(journal, { root, repo, forward, strict, onStep }) {
  const { base, items } = journal
  // An earlier try may have been stopped while it was clearing these.
  prepareFolder(base)
  const place = (name) => path.join(root, name)
  const wanted = (item) => (forward ? item.goal : item.was)
  const unwanted = (item) => (forward ? item.was : item.goal)
  const leftAlone = new Map()
  const signatures = new Map()
  const sameLetters = new Map()
  for (const item of items) sameLetters.set(fold(item.path), [...(sameLetters.get(fold(item.path)) ?? []), item])
  const twins = (item) => sameLetters.get(fold(item.path)).filter((other) => other !== item)

  function leave(item, why, at) {
    if (strict) throw new NewWork(item.path, why)
    if (!leftAlone.has(item.path)) leftAlone.set(item.path, { path: item.path, why, ...(at && { at }) })
  }

  // On this Mac `Button.js` also answers to `button.js`. Where both names matter, only the exact one counts.
  function exactly(item) {
    if (!twins(item).length) return true
    const last = path.basename(item.path)
    const listed = fs.readdirSync(path.dirname(place(item.path)))
    return listed.includes(last) || listed.some((other) => other.normalize('NFC') === last.normalize('NFC'))
  }

  const reachable = (name) => parents(name).every((folder) => lstat(place(folder))?.isDirectory())

  async function look(item) {
    if (!reachable(item.path)) return null
    const entry = await readEntry(place(item.path))
    return entry && reachable(item.path) && exactly(item) ? entry : null
  }

  function kept(folder) {
    return fs
      .readdirSync(path.join(base, folder))
      .map((name) => ({ index: Number.parseInt(name, 10), file: path.join(base, folder, name) }))
      .map((entry) => ({ ...entry, item: items[entry.index] }))
  }

  // Puts a file into the project only if its place is free.
  function enter(file, name) {
    const stat = fs.lstatSync(file)
    if (stat.isDirectory()) {
      if (lstat(place(name))) return false
    }
    try {
      // A folder cannot be linked. Renaming one fails unless its place is free or an empty folder.
      if (stat.isDirectory()) fs.renameSync(file, place(name))
      else if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(file, { encoding: 'buffer' }), place(name))
      else fs.linkSync(file, place(name))
    } catch (error) {
      if (error.code === 'EEXIST' || error.code === 'ENOTEMPTY' || absent(error)) return false
      throw error
    }
    return true
  }

  function giveBack(item, file) {
    makeParents(item.path)
    if (enter(file, item.path)) {
      if (lstat(file)) fs.unlinkSync(file)
      leave(item, 'changed while Last Good Take was moving files')
    } else leave(item, 'changed while Last Good Take was moving files; one version is kept apart', file)
  }

  function makeParents(name) {
    for (const folder of parents(name).reverse()) {
      const stat = lstat(place(folder))
      if (stat?.isDirectory()) continue
      if (stat) return false
      fs.mkdirSync(place(folder))
      const old = journal.oldFolders.find((entry) => entry.path === folder)
      if (!forward && old) fs.chmodSync(place(folder), old.perm)
    }
    return true
  }

  async function takeOut(item, folder, index) {
    const file = freeName(path.join(base, folder), index)
    await onStep?.('before moving out', item.path)
    // Looked at again with nothing awaited in between: a parent may have become a link to somewhere else.
    if (!reachable(item.path)) return leave(item, 'something new is in the way of its folder')
    try {
      fs.renameSync(place(item.path), file)
    } catch (error) {
      if (absent(error)) return
      throw error
    }
    await onStep?.('moved out', item.path)
    const entry = await readEntry(file)
    if (!isVersion(entry, unwanted(item), wanted(item))) return giveBack(item, file)
    signatures.set(file, { item, signature: entry.signature })
  }

  async function putIn(item, index) {
    const version = wanted(item)
    const file = await source(item, version, index)
    // What was on disk before going back is kept apart if it cannot return; a frame's version is in the store.
    const apart = path.basename(path.dirname(file)) === 'old' ? file : undefined
    if (!makeParents(item.path)) return leave(item, 'something new is in the way of its folder', apart)
    await onStep?.('before placing', item.path)
    if (!reachable(item.path)) return leave(item, 'something new is in the way of its folder', apart)
    if (!enter(file, item.path)) {
      if (isVersion(await look(item), version, unwanted(item))) return
      return leave(item, 'something new is in its place', apart)
    }
    await onStep?.('placed', item.path)
    fs.unlinkSync(file)
    await onStep?.('second name removed', item.path)
  }

  async function source(item, version, index) {
    const ready = forward
      ? [path.join(base, 'new', String(index))]
      : kept('old').filter((entry) => entry.item === item).map((entry) => entry.file)
    for (const file of ready) if (isVersion(await readEntry(file), version, unwanted(item))) return file
    const file = path.join(base, 'new', `${index}-${randomBytes(4).toString('hex')}`)
    await repo.read([version.sha], (sha, bytes) => writeVersion(file, version, bytes))
    return file
  }

  // Somebody's new work can rest outside the project: a kill came between moving a file out and
  // checking it, or a writer still held the old file open. It returns to its place if that is free.
  if (!strict) {
    for (const [folder, side] of [['old', 'was'], ['out', 'goal']]) {
      for (const { item, index, file } of kept(folder)) {
        const rival = side === 'was' ? item.goal : item.was
        if (sameFile(file, place(item.path))) fs.unlinkSync(file)
        else if (!isVersion(await readEntry(file), item[side], rival)) {
          const inPlace = await look(item)
          if (!forward && side === 'was' && inPlace && isVersion(inPlace, item.goal, item.was)) await takeOut(item, 'out', index)
          giveBack(item, file)
        }
      }
    }
  }

  const order = items.map((item, index) => ({ item, index })).sort((a, b) => deepestFirst(a.item.path, b.item.path))
  for (const { item, index } of order) {
    const entry = await look(item)
    if (!entry || isVersion(entry, wanted(item), unwanted(item))) continue
    // A folder may still empty itself below; if it does not, putting the file in will say so.
    if (entry.type === 'folder' && wanted(item)) continue
    if (isVersion(entry, unwanted(item), wanted(item))) await takeOut(item, forward ? 'old' : 'out', index)
    // `Src/a.js` and `src/a.js` are one file while something else keeps the folder Src in place.
    else if (twins(item).some((other) => isVersion(entry, other.was) || isVersion(entry, other.goal))) continue
    else leave(item, 'changed since the last frame')
  }

  const folders = forward ? journal.oldFolders.map((entry) => entry.path) : journal.newFolders
  for (const folder of [...folders].sort(deepestFirst)) {
    if (removeIfEmpty(place(folder))) await onStep?.('folder removed', folder)
  }

  for (const { item, index } of order) {
    if (!wanted(item) || leftAlone.has(item.path)) continue
    if (!isVersion(await look(item), wanted(item), unwanted(item))) await putIn(item, index)
  }
  if (!forward) for (const { path: folder } of journal.oldFolders) makeParents(folder + '/x')

  for (const [file, { item, signature }] of signatures) {
    const entry = await readEntry(file)
    if (entry && entry.signature !== signature && !isVersion(entry, unwanted(item), wanted(item))) {
      leftAlone.set(item.path, { path: item.path, why: 'was still being written; its newest version is kept apart', at: file })
    }
  }
  return [...leftAlone.values()]
}

function sameContent(a, b) {
  const [first, second] = [fs.lstatSync(a), fs.lstatSync(b)]
  if (first.isSymbolicLink()) return second.isSymbolicLink() && fs.readlinkSync(a) === fs.readlinkSync(b)
  if (first.isDirectory()) {
    const names = fs.readdirSync(a)
    return second.isDirectory() && names.every((name) => lstat(path.join(b, name)) && sameContent(path.join(a, name), path.join(b, name)))
  }
  return second.isFile() && fs.readFileSync(a).equals(fs.readFileSync(b))
}

/**
 * Ends a journal's moving folder: what was moved out stays in the recovery folder `kept`, which may
 * be on another disk, and the rest goes. Returns where each file is.
 */
export async function keepMoved({ base, items }, { root, kept, onStep }) {
  prepareFolder(base)
  for (const folder of ['old', 'out']) {
    if (base !== kept) {
      fs.mkdirSync(path.join(kept, folder), { recursive: true, mode: 0o700 })
      fs.rmSync(path.join(kept, 'part'), { recursive: true, force: true })
    }
    for (const name of fs.readdirSync(path.join(base, folder))) {
      const from = path.join(base, folder, name)
      const item = items[Number.parseInt(name, 10)]
      if (sameFile(from, path.join(root, item.path))) fs.unlinkSync(from)
      else if (base !== kept) {
        const to = freeName(path.join(kept, folder), Number.parseInt(name, 10))
        const part = path.join(kept, 'part')
        // A writer may still hold the old file open, so the last comparison comes right before the removal.
        for (let attempt = 1; !(lstat(to) && sameContent(from, to)); attempt += 1) {
          if (attempt > COPY_ATTEMPTS) throw new Error(`${from} keeps changing while it is copied`)
          fs.rmSync(to, { recursive: true, force: true })
          fs.cpSync(from, part, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true })
          await onStep?.('copied to the store', item.path)
          fs.renameSync(part, to)
          await onStep?.('kept in the store', item.path)
        }
        fs.rmSync(from, { recursive: true })
      }
    }
  }
  // Read from the recovery folder, because an earlier try may already have brought some files there.
  const recovered = []
  for (const folder of ['old', 'out']) {
    for (const name of fs.readdirSync(path.join(kept, folder))) {
      recovered.push({ path: items[Number.parseInt(name, 10)].path, at: path.join(kept, folder, name) })
    }
  }
  if (base === kept) fs.rmSync(path.join(base, 'new'), { recursive: true, force: true })
  else discardFolder(base)
  return recovered
}
