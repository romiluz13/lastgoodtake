import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { LastGoodTakeError } from '../errors.js'

const GUARD_MS = 10_000

// Process numbers are used again, so a lock also names the moment its process started.
function startOf(pid) {
  // Linux counts that from the start of the computer, so setting the clock does not change it.
  try {
    const ticks = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ')[19]
    return `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()} ${ticks}`
  } catch {
    // Elsewhere `ps` knows it, in the time zone it is asked in.
  }
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }, (error, stdout) =>
      resolve(error ? null : stdout.trim()),
    )
  })
}

let ownStart

function readLock(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    // A lock appears whole, so a damaged one is what a power cut left.
    if (error instanceof SyntaxError) return { pid: null }
    throw error
  }
}

async function isHeld({ pid, startedAt }) {
  if (pid === null) return false
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (error.code === 'ESRCH') return false
  }
  const actual = await startOf(pid)
  return actual === null || startedAt === null || actual === startedAt
}

/** Takes the project's lock for this process, or throws 'locked'. Returns the function that gives it up. */
export async function takeLock(file, root) {
  ownStart ??= startOf(process.pid)
  const draft = `${file}.${randomBytes(4).toString('hex')}`
  const guard = `${file}.takeover`
  fs.writeFileSync(draft, JSON.stringify({ pid: process.pid, startedAt: await ownStart }), { flag: 'wx', mode: 0o600 })

  // A link appears whole or not at all, and only if nobody has the name.
  function take() {
    try {
      fs.linkSync(draft, file)
      return true
    } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
  }

  function enterGuard() {
    try {
      fs.mkdirSync(guard)
      return true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const stat = fs.statSync(guard, { throwIfNoEntry: false })
      if (stat && Date.now() - stat.mtimeMs > GUARD_MS) fs.rmSync(guard, { recursive: true, force: true })
      return false
    }
  }

  try {
    for (;;) {
      if (take()) break
      const holder = readLock(file)
      if (!holder) continue
      if (await isHeld(holder)) {
        throw new LastGoodTakeError('locked', `Last Good Take is already running for ${root} (process ${holder.pid}).`, { pid: holder.pid })
      }
      // Its process is gone. One at a time may clear it, after looking again.
      if (enterGuard()) {
        try {
          const now = readLock(file)
          if (now && !(await isHeld(now))) fs.unlinkSync(file)
        } finally {
          fs.rmSync(guard, { recursive: true, force: true })
        }
      } else await wait(20)
    }
    const { ino } = fs.lstatSync(file)
    return () => {
      if (fs.lstatSync(file, { throwIfNoEntry: false })?.ino === ino) fs.unlinkSync(file)
    }
  } finally {
    fs.rmSync(draft, { force: true })
  }
}
