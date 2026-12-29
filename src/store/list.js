import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LastGoodTakeError } from '../errors.js'
import { lstat } from './files.js'
import { projectGit, splitNul } from './git.js'

// While files move on a project that sits on another disk than the store, they rest here.
export const MOVING_FOLDER = '.lastgoodtake-moving'

const CACHES = new Set(
  ['node_modules', '.git', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.venv', 'venv', '__pycache__'],
)
const BUILD_OUTPUT = new Set(['dist', 'build', 'out', 'target', 'vendor'])
const CACHES_AND_OUTPUT = new Set([...CACHES, ...BUILD_OUTPUT])
const SHOWN_EXAMPLES = new Set(['.env.example', '.env.sample', '.dev.vars.example', '.dev.vars.sample'])
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519|xmss)(_sk)?([._-].*)?$/
const DATABASE = /\.(db|sqlite[^/]*)(-(wal|shm|journal))?$/i

const join = (folder, name) => (folder ? `${folder}/${name}` : name)
const byPath = ([a], [b]) => (a < b ? -1 : 1)

function neverSaved(name) {
  if (/^\.(env|dev\.vars|netrc$|pypirc$)/i.test(name) && !SHOWN_EXAMPLES.has(name)) return 'a secret'
  if (SSH_KEY.test(name) && !name.endsWith('.pub')) return 'a private key'
  if (DATABASE.test(name)) return 'a database'
  return null
}

export async function findRoot(folder) {
  let start
  try {
    start = fs.realpathSync.native(folder)
  } catch {
    throw new LastGoodTakeError('no-folder', `There is no folder at ${folder}.`)
  }
  let root = start
  for (let at = start; ; at = path.dirname(at)) {
    if (lstat(path.join(at, '.git'))) {
      root = fs.realpathSync.native((await askGit(at, ['rev-parse', '--show-toplevel'])).toString().replace(/\n$/, ''))
      break
    }
    if (at === path.dirname(at)) break
  }
  if (root === path.dirname(root) || root === fs.realpathSync.native(os.homedir())) {
    throw new LastGoodTakeError(
      'too-wide',
      `Last Good Take works on one project, and ${root} is more than that. Open it in the project's own folder` +
        (root === start ? '.' : `, and run "git init" there first, because Git treats all of ${root} as one project.`),
    )
  }
  return root
}

export const gitFailed = (folder, stderr) =>
  new LastGoodTakeError('git-failed', `Git could not read ${folder}, so nothing was saved. Git said: ${stderr}`)

async function askGit(folder, args, onWarning) {
  const { code, stdout, stderr } = await projectGit(folder, args)
  if (code !== 0) throw gitFailed(folder, stderr)
  onWarning?.(stderr)
  return stdout
}

// What is on disk, one folder at a time, under the exact names it has there.
function openDisk(root) {
  const listings = new Map()
  const folders = new Map([['', '']])

  function listing(folder) {
    if (!listings.has(folder)) {
      let found = null
      try {
        found = new Map(fs.readdirSync(path.join(root, folder), { withFileTypes: true }).map((entry) => [entry.name, entry]))
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') found = error
      }
      listings.set(folder, found)
    }
    return listings.get(folder)
  }

  function within(folder, name) {
    const names = listing(folder)
    if (!(names instanceof Map)) return null
    if (names.has(name)) return names.get(name)
    // Git may know `button.js` while the disk says `Button.js`, and here both open the same file.
    const inode = (other) => {
      try {
        return fs.lstatSync(path.join(root, folder, other)).ino
      } catch {
        return null
      }
    }
    const wanted = inode(name)
    return wanted === null ? null : ([...names.values()].find((entry) => inode(entry.name) === wanted) ?? null)
  }

  // The real name of a folder, or null when it is missing or reached through a link.
  function realFolder(folder) {
    if (!folders.has(folder)) {
      const cut = folder.lastIndexOf('/')
      const parent = realFolder(cut < 0 ? '' : folder.slice(0, cut))
      const entry = parent === null ? null : within(parent, folder.slice(cut + 1))
      folders.set(folder, entry?.isDirectory() ? join(parent, entry.name) : null)
    }
    return folders.get(folder)
  }

  return {
    listing,
    find(name) {
      const cut = name.lastIndexOf('/')
      const folder = realFolder(cut < 0 ? '' : name.slice(0, cut))
      const entry = folder === null ? null : within(folder, name.slice(cut + 1))
      return entry && { path: join(folder, entry.name), entry }
    },
  }
}

const folderWhy = (name) => (CACHES.has(name) ? 'dependencies or cache' : 'build output')
const covers = (entries, name) => entries.find((entry) => entry === name || (entry.endsWith('/') && name.startsWith(entry)))

/**
 * Every file that may count, with whether Git tracks it, and what is left out with the reason.
 * `gitDir` is a repository of our own, through which Git reads the .gitignore files of a folder without Git.
 * `heldBack` names what Git ignored before going back; it stays out until Git ignores it again or tracks it.
 */
export async function listFiles(root, { gitDir, heldBack = [] }) {
  const disk = openDisk(root)
  const files = new Map()
  const skipped = new Map()
  const ignored = new Set()
  const visited = new Set()

  function skip(name, why, tracked = false) {
    const known = skipped.get(name)
    skipped.set(name, { path: name, why, tracked: tracked || Boolean(known?.tracked) })
  }

  function folderIsSkipped(name, names, tracked) {
    const parts = name.split('/')
    for (let i = 0; i < parts.length; i += 1) {
      if (!names.has(parts[i])) continue
      if (parts[i] !== '.git') skip(parts.slice(0, i + 1).join('/') + '/', folderWhy(parts[i]), tracked)
      return true
    }
    return false
  }

  function add(name, tracked, names = CACHES) {
    const cut = name.lastIndexOf('/')
    if (cut > 0 && folderIsSkipped(name.slice(0, cut), names, tracked)) return
    if (name.includes('\ufffd')) return skip(name, 'its name is not plain text', tracked)
    const why = name.split('/').map(neverSaved).find(Boolean)
    if (why) return skip(name, why, tracked)
    files.set(name, tracked || files.get(name) === true)
  }

  const hasGit = (folder) => disk.listing(folder) instanceof Map && disk.listing(folder).has('.git')

  // Without Git, a .gitignore anywhere means that somebody chose what stays out.
  function hasIgnoreFile(folder) {
    const names = disk.listing(folder)
    if (!(names instanceof Map)) return false
    if (names.has('.gitignore')) return true
    return [...names].some(
      ([name, entry]) =>
        entry.isDirectory() && !CACHES_AND_OUTPUT.has(name) && !hasGit(join(folder, name)) && hasIgnoreFile(join(folder, name)),
    )
  }

  const withoutGit = !lstat(path.join(root, '.git'))
  const as = (folder) => (withoutGit && folder === '' ? [`--git-dir=${gitDir}`, `--work-tree=${root}`] : [])

  // A nested repository knows nothing of the ignore rules around it.
  async function ignoredAround(names, around) {
    const found = new Set()
    for (const outer of names.length ? around : []) {
      const start = outer ? outer.length + 1 : 0
      const args = [...as(outer), 'check-ignore', '--no-index', '--stdin', '-z']
      const { code, stdout, stderr } = await projectGit(path.join(root, outer), args, names.map((name) => name.slice(start) + '\0').join(''))
      if (code > 1) throw gitFailed(path.join(root, outer), stderr)
      for (const name of splitNul(stdout)) found.add(join(outer, name))
    }
    return found
  }

  async function listRepository(folder, around = []) {
    if (visited.has(folder)) return
    visited.add(folder)
    const at = path.join(root, folder)
    const unreadable = (warnings) => {
      for (const [, name] of warnings.matchAll(/^warning: could not open directory '(.*?)\/?': /gm)) {
        skip(join(folder, name) + '/', 'it cannot be read')
      }
    }
    const [tracked, others, hidden] = await Promise.all([
      askGit(at, [...as(folder), 'ls-files', '-c', '-z']),
      askGit(at, [...as(folder), 'ls-files', '-o', '--exclude-standard', '-z'], unreadable),
      askGit(at, [...as(folder), 'ls-files', '-o', '-i', '--exclude-standard', '--directory', '-z']),
    ])
    const names = as(folder).length ? CACHES_AND_OUTPUT : CACHES
    for (const name of splitNul(hidden)) ignored.add(join(folder, name))
    let submodules
    for (const name of splitNul(tracked)) {
      const found = disk.find(join(folder, name))
      if (!found) continue
      if (!found.entry.isDirectory()) add(found.path, true)
      else if (hasGit(found.path)) {
        submodules ??= await declaredSubmodules(at)
        if (submodules.has(name)) skip(found.path + '/', 'a submodule', true)
        else await listRepository(found.path, [...around, folder])
      }
    }
    const untracked = splitNul(others).map((name) => join(folder, name))
    const outside = await ignoredAround(untracked, around)
    for (const name of untracked) {
      if (name.startsWith(MOVING_FOLDER + '/')) continue
      if (outside.has(name)) ignored.add(name)
      // Git prints a folder with its own Git as one line that ends in a slash.
      else if (name.endsWith('/')) await listNested(name.slice(0, -1), [...around, folder], names)
      else {
        const found = disk.find(name)
        if (found && !found.entry.isDirectory()) add(found.path, false, names)
      }
    }
  }

  async function listNested(folder, around = [], names = CACHES) {
    if (folderIsSkipped(folder, names, false)) return
    if (hasGit(folder)) await listRepository(folder, around)
    else await listPlainFolder(folder)
  }

  async function listPlainFolder(folder) {
    const names = disk.listing(folder)
    if (names === null) return
    if (names instanceof Error) return skip(folder ? folder + '/' : './', 'it cannot be read')
    for (const [name, entry] of names) {
      const at = join(folder, name)
      if (at === MOVING_FOLDER) continue
      if (!entry.isDirectory()) add(at, false)
      else if (CACHES_AND_OUTPUT.has(name)) skip(at + '/', folderWhy(name))
      else await listNested(at)
    }
  }

  if (!withoutGit || hasIgnoreFile('')) await listRepository('')
  else await listPlainFolder('')

  const stillHeld = [...new Set(heldBack)].filter((name) => !covers([...ignored], name) && files.get(name) !== true)
  for (const [name, tracked] of files) {
    const held = !tracked && covers(stillHeld, name)
    if (!held) continue
    files.delete(name)
    ignored.add(held)
  }
  return {
    files: new Map([...files].sort(byPath)),
    skipped: [...skipped.values()],
    ignored: [...ignored].sort(),
    heldBack: stillHeld,
    disk,
  }
}

async function declaredSubmodules(at) {
  if (!lstat(path.join(at, '.gitmodules'))?.isFile()) return new Set()
  const { stdout } = await projectGit(at, ['config', '-z', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'])
  return new Set(splitNul(stdout).map((line) => line.slice(line.indexOf('\n') + 1)))
}
