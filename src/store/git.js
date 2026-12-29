import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { LastGoodTakeError } from '../errors.js'

const deflate = promisify(zlib.deflate)
const PACK_TYPE = { tree: 2, blob: 3 }
const UNPACK_LIMIT = 100
const MANY = 500

export function hashObject(type, bytes) {
  return createHash('sha1').update(`${type} ${bytes.length}\0`).update(bytes).digest('hex')
}

function start(args, cwd, extraEnv) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const child = spawn('git', args, { cwd, env: { ...env, LC_ALL: 'C', ...extraEnv } })
  const errors = []
  child.stderr.on('data', (chunk) => errors.push(chunk))
  // A Git that stops early closes its input; its exit code says why.
  child.stdin.on('error', () => {})
  child.finished = new Promise((resolve, reject) => {
    child.on('error', (error) =>
      reject(
        error.code === 'ENOENT'
          ? new LastGoodTakeError('no-git', 'Last Good Take needs Git, and it could not be started. Install Git and try again.')
          : error,
      ),
    )
    child.on('close', (code) => resolve({ code, stderr: Buffer.concat(errors).toString().trim() }))
  })
  child.finished.catch(() => {})
  return child
}

async function run(args, cwd, extraEnv, input = '') {
  const child = start(args, cwd, extraEnv)
  const output = []
  child.stdout.on('data', (chunk) => output.push(chunk))
  child.stdin.end(input)
  const { code, stderr } = await child.finished
  return { code, stderr, stdout: Buffer.concat(output) }
}

// The project's own Git. Only commands that read are ever passed in.
export function projectGit(folder, args, input) {
  const env = {
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_CEILING_DIRECTORIES: path.dirname(folder),
  }
  return run(['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args], folder, env, input)
}

export function splitNul(buffer) {
  return buffer.toString().split('\0').filter(Boolean)
}

function packHeader(type, length) {
  const bytes = []
  let byte = (PACK_TYPE[type] << 4) | (length & 15)
  for (let rest = length >>> 4; rest; rest >>>= 7) {
    bytes.push(byte | 128)
    byte = rest & 127
  }
  return Buffer.from([...bytes, byte])
}

// The private repository. The user's Git settings do not reach it.
export function openRepo(dir) {
  const env = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
  const at = ['--git-dir=' + dir]

  async function must(args, input) {
    const result = await run([...at, ...args], path.dirname(dir), env, input)
    if (result.code !== 0) {
      throw new LastGoodTakeError('store', `Last Good Take could not write to its own store at ${dir}. Git said: ${result.stderr}`)
    }
    return result.stdout
  }

  return {
    dir,

    async create() {
      await must(['init', '-q', '--bare', '--shared=0600', '--template='])
      fs.appendFileSync(path.join(dir, 'config'), '[gc]\n\tauto = 0\n[core]\n\tfsync = committed,loose-object\n')
    },

    async missing(shas) {
      if (!shas.length) return new Set()
      if (shas.length > MANY) {
        // Git looks at its folders again for every object it does not find: 5 s for 20,000 of them.
        const all = await must(['cat-file', '--batch-all-objects', '--unordered', '--batch-check=%(objectname)', '--buffer'])
        const held = new Set(all.toString().split('\n'))
        return new Set(shas.filter((sha) => !held.has(sha)))
      }
      const out = await must(['cat-file', '--batch-check', '--buffer'], shas.join('\n') + '\n')
      return new Set(out.toString().split('\n').filter((line) => line.endsWith(' missing')).map((line) => line.split(' ')[0]))
    },

    // One pack per call: on 20,000 files, one file per object took five times as long.
    async write(objects) {
      if (!objects.length) return
      const args = objects.length < UNPACK_LIMIT ? ['unpack-objects', '-q'] : ['index-pack', '--stdin']
      const child = start([...at, ...args], path.dirname(dir), env)
      child.stdout.resume()
      const sum = createHash('sha1')
      const send = async (bytes) => {
        if (!child.stdin.write(bytes)) {
          await Promise.race([new Promise((resolve) => child.stdin.once('drain', resolve)), child.finished])
        }
      }
      const header = Buffer.from('PACK\0\0\0\x02\0\0\0\0', 'latin1')
      header.writeUInt32BE(objects.length, 8)
      sum.update(header)
      await send(header)
      for (let i = 0; i < objects.length; i += 64) {
        const packed = await Promise.all(
          objects.slice(i, i + 64).map(async ({ type, bytes }) =>
            Buffer.concat([packHeader(type, bytes.length), await deflate(bytes, { level: 1 })]),
          ),
        )
        for (const bytes of packed) {
          sum.update(bytes)
          await send(bytes)
        }
      }
      child.stdin.end(sum.digest())
      const { code, stderr } = await child.finished
      if (code !== 0) {
        throw new LastGoodTakeError('store', `Last Good Take could not save to its store at ${dir}. Git said: ${stderr}`)
      }
    },

    hold: (id, tree) => must(['update-ref', `refs/frames/${id}`, tree]),

    async entries(tree) {
      const out = await must(['ls-tree', '-r', '-z', '--full-tree', tree])
      return splitNul(out).map((line) => {
        const tab = line.indexOf('\t')
        const [mode, , sha] = line.slice(0, tab).split(' ')
        return { path: line.slice(tab + 1), mode, sha }
      })
    },

    async read(shas, onObject) {
      if (!shas.length) return
      const child = start([...at, 'cat-file', '--batch', '--buffer'], path.dirname(dir), env)
      child.stdin.end(shas.join('\n') + '\n')
      let pending = Buffer.alloc(0)
      let index = 0
      let wanted = 0
      const chunks = []
      let held = 0
      for await (const chunk of child.stdout) {
        chunks.push(chunk)
        held += chunk.length
        if (held < wanted) continue
        pending = Buffer.concat(chunks)
        for (;;) {
          const line = pending.indexOf(10)
          if (line < 0) break
          const [sha, , size] = pending.subarray(0, line).toString().split(' ')
          const end = line + 1 + Number(size)
          if (Number.isNaN(end)) {
            throw new LastGoodTakeError('store', `Last Good Take's store at ${dir} is damaged: ${sha} is missing. Nothing was changed.`)
          }
          wanted = end + 1
          if (pending.length < wanted) break
          onObject(sha, pending.subarray(line + 1, end))
          index += 1
          pending = pending.subarray(wanted)
          wanted = 0
        }
        chunks.length = 0
        chunks.push(pending)
        held = pending.length
      }
      if (index !== shas.length) throw new LastGoodTakeError('store', `Last Good Take could not read its store at ${dir}.`)
    },
  }
}
