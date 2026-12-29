import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { after } from 'node:test'
import { openStore } from '../src/store.js'

const made = []
// The person's own Git settings and ~/.lastgoodtake never reach a test.
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-home-')))
made.push(process.env.HOME)
delete process.env.XDG_CONFIG_HOME
delete process.env.LASTGOODTAKE_HOME
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
})

export function tempDir(name = 'project') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-test-')))
  made.push(dir)
  const inner = path.join(dir, name)
  fs.mkdirSync(inner)
  return inner
}

export function gitEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  return {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'T',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 'T',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    ...extra,
  }
}

// A commit may start Git's own background maintenance, which would change .git while a test looks at it.
export const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'maintenance.auto=false', ...args], { cwd, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()

export function gitProject() {
  const root = tempDir()
  git(root, 'init', '-q', '-b', 'main')
  return root
}

export function write(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
}

export const read = (root, name) => fs.readFileSync(path.join(root, name), 'utf8')

// Everything in a folder, as { path: 'text' | 'link:target' | 'folder' }, without .git.
export function look(root, dir = '') {
  const seen = {}
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const name = path.posix.join(dir, entry.name)
    if (entry.isSymbolicLink()) seen[name] = 'link:' + fs.readlinkSync(path.join(root, name))
    else if (entry.isDirectory()) {
      const inside = look(root, name)
      if (Object.keys(inside).length) Object.assign(seen, inside)
      else seen[name] = 'folder'
    } else if (entry.isFile()) seen[name] = read(root, name)
    else seen[name] = 'other'
  }
  return seen
}

// A clock ahead of the real one, so that files a test has just written count as quiet.
export const later = () => Date.now() + 60_000

export async function open(t, root, options = {}) {
  const home = options.home ?? path.join(path.dirname(root), 'home')
  const store = await openStore(root, { now: later, ...options, home })
  t.after(() => store.close())
  return store
}

// Every byte the private store holds, to prove that something was never saved.
export function storeHolds(store, text) {
  const objects = execFileSync(
    'git',
    ['--git-dir=' + path.join(store.dir, 'repo.git'), 'cat-file', '--batch-all-objects', '--batch', '--buffer'],
    { env: gitEnv(), maxBuffer: 1 << 28 },
  )
  return objects.includes(text)
}

export function filesIn(store, frame) {
  const out = execFileSync(
    'git',
    ['--git-dir=' + path.join(store.dir, 'repo.git'), 'ls-tree', '-r', '-z', '--name-only', frame.tree],
    { env: gitEnv() },
  )
  return out.toString().split('\0').filter(Boolean)
}

export function setEnv(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const old = process.env[name]
    process.env[name] = value
    t.after(() => {
      if (old === undefined) delete process.env[name]
      else process.env[name] = old
    })
  }
}

export function fingerprint(dir) {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const file = path.join(entry.parentPath, entry.name)
      const stat = fs.lstatSync(file)
      return [file, stat.mode, stat.mtimeMs, entry.isFile() ? fs.readFileSync(file, 'base64') : ''].join(' ')
    })
    .sort()
}
