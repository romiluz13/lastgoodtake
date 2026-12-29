import fs from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { absent } from './files.js'
import { hashObject } from './git.js'
import { listFiles } from './list.js'

export const MAX_BYTES = 20 * 1024 * 1024
const SETTLED_MS = 2000
const TOGETHER = 64
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
const HEADER = '-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----'
// A key file, or a key inside JSON or YAML: the header with key text after it. Code that only names the header is not one.
const PRIVATE_KEY = new RegExp(`^${HEADER}|${HEADER}(?:\\\\[nr]|[\\s"'\`+,])*(?:[A-Za-z0-9+/=]{20}|Proc-Type:)`, 'm')

// npm keeps logins in this file. A line that only names an environment variable holds none.
const NPM_LOGIN = /^\s*(?:[^\s#;=]*:)?_?(?:auth|authToken|password)\s*=\s*(?!["']?\$\{[^}]*\}["']?\s*$)\S|:\/\/[^\s/:@]*:(?!\$\{)[^\s/@]+@/im

const signature = (stat) => `${stat.size}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`

// An archive or a clock that was wrong can date a file in the future. Such a time says nothing about when
// it was written; a real write still shows in the other one, which the computer sets by itself.
const timesOf = (stat) => [Number(stat.mtimeMs), Number(stat.ctimeMs)]

function holdsPrivateKey(bytes) {
  return bytes.includes('PRIVATE KEY') && PRIVATE_KEY.test(bytes.toString('latin1').replace(/^\xef\xbb\xbf/, ''))
}

// One read gives the hash and the bytes. Links are never followed, and a pipe never blocks.
// Returns null when nothing is there.
export async function readEntry(file, known) {
  for (let attempt = 1; ; attempt += 1) {
    let handle
    try {
      const seen = fs.lstatSync(file, { bigint: true })
      if (seen.isSymbolicLink()) {
        const bytes = fs.readlinkSync(file, { encoding: 'buffer' })
        return { type: 'link', perm: 0, sha: hashObject('blob', bytes), bytes, stat: seen }
      }
      if (seen.isDirectory()) return { type: 'folder' }
      if (!seen.isFile()) return { type: 'other', why: 'not an ordinary file', stat: seen }
      const perm = Number(seen.mode & 0o777n)
      if (seen.size > MAX_BYTES) return { type: 'other', why: 'larger than 20 MB', stat: seen }
      if (known && known.signature === signature(seen)) {
        return { type: 'file', perm, sha: known.sha, signature: known.signature, settled: true, stat: seen }
      }
      const startedAt = Date.now()
      handle = await open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
      const before = await handle.stat({ bigint: true })
      if (!before.isFile() || before.size > MAX_BYTES) continue
      const bytes = await handle.readFile()
      const after = await handle.stat({ bigint: true })
      const steady = signature(before) === signature(after)
      if (!steady && attempt < 3) continue
      if (holdsPrivateKey(bytes)) return { type: 'other', why: 'a private key', stat: after }
      if (path.basename(file).toLowerCase() === '.npmrc' && NPM_LOGIN.test(bytes.toString())) {
        return { type: 'other', why: 'a secret', stat: after }
      }
      return {
        type: 'file',
        perm: Number(after.mode & 0o777n),
        sha: hashObject('blob', bytes),
        bytes,
        stat: after,
        signature: signature(after),
        settled: steady && timesOf(after).every((time) => Math.abs(time - startedAt) > SETTLED_MS),
      }
    } catch (error) {
      if (absent(error)) return null
      if (error.code === 'ELOOP' && attempt < 3) continue
      // The computer is short of something: a frame that quietly misses files is worse than no frame.
      if (['EMFILE', 'ENFILE', 'ENOMEM'].includes(error.code)) throw error
      return { type: 'other', why: 'it cannot be read' }
    } finally {
      await handle?.close()
    }
  }
}

export function gitMode(entry) {
  if (entry.type === 'link') return '120000'
  return entry.perm & 0o100 ? '100755' : '100644'
}

export function buildTrees(files) {
  const top = new Map()
  for (const [name, entry] of files) {
    const parts = name.split('/')
    const last = parts.pop()
    let folder = top
    for (const part of parts) {
      if (!folder.has(part)) folder.set(part, new Map())
      folder = folder.get(part)
    }
    folder.set(last, entry)
  }
  const trees = []
  const build = (folder) => {
    const rows = [...folder].map(([name, entry]) => {
      const isFolder = entry instanceof Map
      const label = Buffer.from(name)
      return {
        // Git sorts a folder as if its name ended in a slash.
        key: isFolder ? Buffer.concat([label, Buffer.from('/')]) : label,
        label,
        mode: isFolder ? '40000' : gitMode(entry),
        sha: isFolder ? build(entry) : entry.sha,
      }
    })
    rows.sort((a, b) => Buffer.compare(a.key, b.key))
    const bytes = Buffer.concat(
      rows.flatMap((row) => [Buffer.from(row.mode + ' '), row.label, Buffer.from([0]), Buffer.from(row.sha, 'hex')]),
    )
    const sha = hashObject('tree', bytes)
    trees.push({ type: 'tree', sha, bytes })
    return sha
  }
  return { tree: build(top), trees }
}

// What is on disk now. `keep(sha, bytes)` receives the bytes of every file that was read.
export async function scan(root, { gitDir, cache = new Map(), heldBack, keep, onProgress }) {
  const listed = await listFiles(root, { gitDir, heldBack })
  const files = new Map()
  const modes = []
  const skipped = [...listed.skipped]
  const nextCache = new Map()
  let newest = 0
  const names = [...listed.files]
  for (let i = 0; i < names.length; i += TOGETHER) {
    const group = names.slice(i, i + TOGETHER)
    const entries = await Promise.all(group.map(([name]) => readEntry(path.join(root, name), cache.get(name))))
    for (const [index, entry] of entries.entries()) {
      const [name, tracked] = group[index]
      if (!entry || entry.type === 'folder') continue
      if (entry.type === 'other') {
        skipped.push({ path: name, why: entry.why, tracked })
        continue
      }
      newest = Math.max(newest, ...timesOf(entry.stat).filter((time) => time <= Date.now() + SETTLED_MS))
      if (entry.bytes) await keep?.(entry.sha, entry.bytes)
      if (entry.settled) nextCache.set(name, { signature: entry.signature, sha: entry.sha })
      files.set(name, { type: entry.type, perm: entry.perm, sha: entry.sha })
      if (entry.type === 'file' && entry.perm !== 0o644 && entry.perm !== 0o755) modes.push([name, entry.perm])
    }
    onProgress?.(Math.min(i + TOGETHER, names.length), names.length)
  }
  skipped.sort((a, b) => (a.path < b.path ? -1 : 1))
  return {
    files,
    modes: Object.fromEntries(modes),
    skipped,
    ignored: listed.ignored,
    heldBack: listed.heldBack,
    disk: listed.disk,
    newest,
    cache: nextCache,
    ...buildTrees(files),
  }
}
