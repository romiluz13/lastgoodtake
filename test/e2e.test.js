import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { visit } from './browser.js'
import { until } from './sheet-helpers.js'
import { tempDir } from './store-helpers.js'

const BIN = new URL('../bin/lastgoodtake.js', import.meta.url).pathname
const take = (name) => fs.readFileSync(new URL(`../demo/${name}.html`, import.meta.url))
const HERE = /^(127\.0\.0\.1|localhost|\[::1\])$/

const processes = () => execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 24, timeout: 15_000 })
  .split('\n').flatMap((line) => {
    const [, pid, parent, command] = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/) ?? []
    return pid ? [{ pid: Number(pid), parent: Number(parent), command }] : []
  })

/** Where the sockets of a process and everything it started lead. */
async function connectionsOf(root) {
  const all = processes()
  const tree = new Set([root])
  for (let size = 0; size !== tree.size;) {
    size = tree.size
    for (const { pid, parent } of all) if (tree.has(parent)) tree.add(pid)
  }
  // lsof ends with 1 when one of the processes has nothing to list, and still prints the rest.
  const { stdout } = await promisify(execFile)('lsof', ['-nP', '-a', '-i', '-Fn', '-p', [...tree].join(',')], { timeout: 15_000 })
    .catch((error) => error)
  const listed = String(stdout ?? '')
  return listed.split('\n').filter((line) => line.includes('->')).map((line) => line.split('->')[1])
}

/** The real command, as a stranger runs it, with every folder it could write to under watch. */
function demo(t, { opensBrowser = false } = {}) {
  const sandbox = path.dirname(tempDir('unused'))
  const at = Object.fromEntries(['tmp', 'home', 'store', 'agents', 'elsewhere'].map((name) => [name, path.join(sandbox, name)]))
  for (const dir of Object.values(at)) fs.mkdirSync(dir)
  fs.writeFileSync(path.join(at.elsewhere, 'mine.txt'), 'mine')
  const env = { ...process.env, TMPDIR: at.tmp, HOME: at.home, LASTGOODTAKE_HOME: at.store, CLAUDE_CONFIG_DIR: at.agents, CODEX_HOME: at.agents }
  for (const name of Object.keys(env)) if (name.startsWith('npm_') || name === 'LASTGOODTAKE_ROOT') delete env[name]
  const opened = path.join(sandbox, 'opened')
  if (opensBrowser) {
    // Stand-ins for the command that opens a browser, so that the visitor's own is never touched.
    const fake = path.join(sandbox, 'bin')
    fs.mkdirSync(fake)
    for (const name of ['open', 'xdg-open']) {
      fs.writeFileSync(path.join(fake, name), '#!/bin/sh\nprintf "%s\\n%s\\n" "$TMPDIR" "$1" > "$OPENED"\n', { mode: 0o755 })
      fs.accessSync(path.join(fake, name), fs.constants.X_OK)
    }
    Object.assign(env, { PATH: `${fake}${path.delimiter}${env.PATH}`, OPENED: opened })
  }
  // Its own process group, so that Ctrl+C can reach it and its Chrome as it does in a terminal.
  const child = spawn(process.execPath, [BIN, 'demo', ...(opensBrowser ? [] : ['--no-open'])], { cwd: at.elsewhere, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  for (const from of [child.stdout, child.stderr]) from.on('data', (chunk) => { out += chunk })
  let code = null
  child.on('close', (status, signal) => { code = status ?? signal })
  const signal = (name) => {
    try { process.kill(-child.pid, name) } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  t.after(async () => {
    if (code !== null) return
    signal('SIGTERM')
    await until('the demo to end', () => code !== null, 10000).catch(() => signal('SIGKILL'))
  })
  return {
    ...at,
    opened,
    pid: child.pid,
    out: () => out,
    says: (what, limit) => until(`the terminal to say ${what}`, () => {
      const found = out.match(what)
      if (!found && code !== null) throw new Error(`lastgoodtake demo ended with ${code}:\n${out}`)
      return found
    }, limit),
    async ctrlC() {
      signal('SIGINT')
      await until('the demo to end after Ctrl+C', () => code !== null, 30_000)
      assert.equal(code, 0, out)
    },
    async leftNothing() {
      await until('its Chrome to be gone', () => !processes().some(({ command }) => command.includes(at.tmp)), 10000)
      for (const dir of ['tmp', 'home', 'store', 'agents']) assert.deepEqual(fs.readdirSync(at[dir]), [], `${dir} was left with something`)
      assert.deepEqual(fs.readdirSync(at.elsewhere), ['mine.txt'])
    },
  }
}

describe('lastgoodtake demo', { concurrency: 2 }, () => {
  test('a stranger sees the lamp get worse, goes back to the good one, and changes their mind', { timeout: 120_000 }, async (t) => {
    const took = []
    const started = Date.now()
    let since = started
    const done = (part) => {
      took.push(`${part}: ${((Date.now() - since) / 1000).toFixed(1)} s`)
      since = Date.now()
    }
    const run = demo(t)
    const reached = new Set()
    // One sample at a time, so that a slow computer is not kept from driving the browser. A missed sample costs nothing.
    let listening = true
    const listen = (async () => {
      while (listening) {
        for (const to of await connectionsOf(run.pid).catch(() => [])) reached.add(to.replace(/:\d+$/, ''))
        await wait(400)
      }
    })()
    t.after(() => { listening = false })

    const [, sheet] = await run.says(/Contact sheet: (\S+)/)
    done('the command to print the sheet')
    await visit(sheet, async (person) => {
      // While the script plays, going back is refused, so the sheet must not yet ask for it.
      await person.sees('Scripted demo: watch the page get worse.')
      assert.doesNotMatch(await person.text(), /Go back to this one/)
      // A busy computer can take much longer than usual over four pictures.
      await run.says(/Your turn/, 60_000)
      done('four prompts, each photographed, and the turn handed over')
      await person.pictures(4)
      await person.sees('press “Go back to this one”')
      done('four cards on the sheet')
      const [, page] = await run.says(/The lamp page: +(\S+)/)
      const [, folder] = await run.says(/Temporary folder: +(.+)/)
      assert.match(run.out(), /scripted demo/)
      assert.match(run.out(), /Go back to this one/)
      assert.match(run.out(), /Nothing of yours is touched/)
      assert.match(run.out(), /Ctrl\+C/)
      assert.ok(folder.startsWith(run.tmp + path.sep), `${folder} is not a temporary folder`)

      const project = path.join(folder, 'dimble-scripted-demo')
      const files = () => fs.readdirSync(project, { recursive: true }).sort()
      const shows = async (name) => {
        assert.deepEqual(files(), ['index.html'])
        assert.deepEqual(fs.readFileSync(path.join(project, 'index.html')), take(name))
        assert.deepEqual(Buffer.from(await (await fetch(page, { signal: AbortSignal.timeout(5000) })).arrayBuffer()), take(name))
      }
      await shows('4-bigger-logo')
      assert.deepEqual(
        await person.evaluate(`[...document.querySelectorAll('#cards .words')].map((words) => words.textContent)`),
        ['“Bigger logo.”', '“More modern.”', '“Make it pop.”', '“A page for our lamp.”'],
      )

      // The result's own heading: the same words are read out to screen readers before the sheet has redrawn.
      const backAt = (card) => until(`the sheet to say it went back to ${card}`, () => person.evaluate(`
        !document.getElementById('result').hidden && document.getElementById('status').textContent.startsWith('Watching')
        && document.getElementById('result-title')?.textContent === ${JSON.stringify(`You are back at “${card}”`)}`))

      await person.click('A page for our lamp.')
      await person.sees('1 file will go back to how it was')
      done('opening the first card')
      await person.click('Go back to this one')
      await backAt('A page for our lamp.')
      done('going back')
      assert.ok(Date.now() - started < 60_000, `going back took ${(Date.now() - started) / 1000} s from the start`)
      await shows('1-a-page-for-our-lamp')
      assert.doesNotMatch(await person.text(), /Scripted demo:/)
      await person.sees('The page looks as it did in frame 1.')
      done('the new picture to match')

      await person.click('Change your mind')
      await person.sees('1 file will go back to how it was')
      await person.click('Go back to this one')
      await backAt('Bigger logo.')
      await shows('4-bigger-logo')
      done('changing their mind')

      await person.go(sheet)
      const loaded = await person.evaluate(`performance.getEntriesByType('resource').map((entry) => new URL(entry.name).hostname)`)
      assert.deepEqual(loaded.filter((host) => !HERE.test(host)), [])
    })

    listening = false
    await listen
    assert.ok(reached.size > 0, 'no connection of the demo was seen, so nothing was checked')
    assert.deepEqual([...reached].filter((host) => !HERE.test(host)), [])
    since = Date.now()
    await run.ctrlC()
    await run.leftNothing()
    done('Ctrl+C and the cleaning up')
    console.log(`How long each part took:\n  ${took.join('\n  ')}`)
  })

  test('the browser it opens for the visitor keeps its own temporary folder', { timeout: 60_000 }, async (t) => {
    const run = demo(t, { opensBrowser: true })
    const [, sheet] = await run.says(/Contact sheet: (\S+)/)
    const [temporary, address] = await until('the browser to be asked for', () => fs.existsSync(run.opened) && fs.readFileSync(run.opened, 'utf8').match(/.+\n.+\n/)?.[0].split('\n'))
    assert.equal(address, sheet)
    // A browser started with the demo's folder for its temporary files would lose them at Ctrl+C.
    assert.equal(temporary, run.tmp)
    await run.ctrlC()
    await run.leftNothing()
  })

  test('Ctrl+C while the script is still playing leaves nothing behind either', { timeout: 60_000 }, async (t) => {
    const run = demo(t)
    await run.says(/Contact sheet:/)
    await wait(300)
    await run.ctrlC()
    await run.leftNothing()
  })
})

test('the lamp pages of the demo ask nothing of any other computer', () => {
  for (const name of ['1-a-page-for-our-lamp', '2-make-it-pop', '3-more-modern', '4-bigger-logo']) {
    assert.doesNotMatch(take(name).toString(), /(https?:)?\/\/[\w.-]+\.\w|@import|<script[^>]+src|<link\b/i, name)
  }
})
