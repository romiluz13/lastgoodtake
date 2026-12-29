#!/usr/bin/env node
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { isLoopback, openCamera } from '../src/camera.js'
import { runDemo } from '../src/demo.js'
import { findDevServer, runDev, serveStatic } from '../src/devserver.js'
import { LastGoodTakeError } from '../src/errors.js'
import { keepFilm, makeFilm, watchFilm } from '../src/film.js'
import { forgetAddress, reachSession, serveSheet, shareAddress } from '../src/server.js'
import { listFrames, openSession } from '../src/session.js'
import { plain, STEERING } from '../src/store/files.js'
import { findRoot } from '../src/store/list.js'
import { openStore } from '../src/store.js'

const USAGE = `lastgoodtake npm run dev          start your dev server and open the contact sheet
lastgoodtake                      open it beside a dev server that already runs, or for a folder with index.html
  --url ADDRESS                   the address of your app, if Last Good Take does not find it
  --page /pricing                 the page to photograph
  --offline                       let the photographed page load nothing from the internet
  --no-open                       print the address of the contact sheet, and open no browser
lastgoodtake demo [--no-open]     try it on a scripted project, with no agent and no network
lastgoodtake save                 save the files of this project as a frame
lastgoodtake frames               list the frames
lastgoodtake back NUMBER          show what going back to a frame would change
lastgoodtake back --finish        finish a going back that was interrupted
lastgoodtake back --put-back      put everything as it was before it
  --json                          with frames or back: print one JSON value, for an agent or a script
lastgoodtake film [--prompts]     make a short film of your app being built, to watch
lastgoodtake film --save [FILE]   save the film you watched
lastgoodtake forget               delete everything Last Good Take holds for this project`

const SHOWN = 20

const say = (text = '') => console.log(text)
const sayJson = (value) => say(JSON.stringify(value).replace(STEERING, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`))
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

const plainLines = (text) => text.split('\n').map(plain).join('\n')

function list(title, rows) {
  if (!rows.length) return
  say(title)
  for (const row of rows.slice(0, SHOWN)) say(`  ${plain(row)}`)
  if (rows.length > SHOWN) say(`  and ${rows.length - SHOWN} more`)
}

const withReason = (entry) => `${entry.path}: ${entry.why}${entry.at ? `, at ${entry.at}` : ''}`

async function ask(question) {
  const lines = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return await new Promise((resolve) => {
      lines.question(question, resolve)
      lines.once('close', () => resolve(''))
    })
  } finally {
    lines.close()
  }
}

function onProgress(done, total) {
  if (!process.stderr.isTTY || total < 1000) return
  process.stderr.write(done === total ? '\r\u001b[K' : `\rReading ${done} of ${total} files`)
}

async function save(store) {
  const frame = await store.save({})
  say(`Frame ${frame.id} saved.`)
  const tracked = frame.skipped.filter((entry) => entry.tracked)
  const others = frame.skipped.length - tracked.length
  list('Not saved, although Git tracks it:', tracked.map((entry) => `${withReason(entry)} (Git tracks it)`))
  if (others) say(`${plural(others, 'other path')} not saved: secrets, databases, large files, dependencies.`)
}

// What to do about a refusal, by its code.
const WAYS_ON = { unfinished: ['Finish: lastgoodtake back --finish', 'Put back: lastgoodtake back --put-back'] }

const READ_AGAIN = 'The files here have changed. Read them again before editing.'

const nextSteps = (dependencies, forAgent) => [
  ...(dependencies ? ['Dependencies changed, run npm install.'] : []),
  forAgent ? READ_AGAIN : 'Tell your agent: I restored the files to an earlier version. Re-read them before editing.',
]

async function frames(store, args, json) {
  const { frames: all, size } = await store.list()
  if (json) return sayJson({ frames: all, size })
  if (!all.length) return say('No frames yet. Save one with: lastgoodtake save')
  for (const frame of all) {
    const time = new Date(frame.at).toLocaleString()
    const notes = [frame.branch, frame.back && `went back to ${frame.back}`, frame.prompt].filter(Boolean)
    say(`${String(frame.id).padStart(4)}  ${time}  ${plain(notes.join(' | '))}`)
  }
  say(`\nThe store holds ${(size / 1e6).toFixed(1)} MB.`)
}

function showPlan(id, plan) {
  if (!plan.write.length && !plan.remove.length) say(`The files are already as they were in frame ${id}.`)
  list(`These files return to frame ${id}:`, plan.write)
  list('These files leave the folder, and are kept in the recovery folder:', plan.remove)
  list('These are left alone:', plan.leftAlone.map(withReason))
  for (const note of plan.notes) say(plain(note))
}

async function back(store, args, json) {
  const forAgent = json || !process.stdin.isTTY
  if (args[0] === '--finish' || args[0] === '--put-back') {
    const done = args[0] === '--finish' ? 'finish' : 'putback'
    const { frame, before, leftAlone, dependencies } = await store.resolve(done)
    const next = done === 'finish' ? nextSteps(dependencies, forAgent) : forAgent ? [READ_AGAIN] : []
    if (json) return sayJson({ done, frame, before, leftAlone, dependencies, next })
    say(done === 'finish' ? 'Going back is finished.' : 'Everything is as it was.')
    list('These are left alone:', leftAlone.map(withReason))
    return next.forEach(say)
  }
  const id = Number(args[0])
  if (!Number.isInteger(id) || id < 1) {
    throw new LastGoodTakeError('usage', 'Give the number of a frame, for example: lastgoodtake back 3. See them with: lastgoodtake frames')
  }
  const { picture, fullPicture } = json ? (await store.list()).frames.find((frame) => frame.id === id) ?? {} : {}
  let digest = args[1] === '--confirm' ? args[2] : null
  if (!digest) {
    const plan = await store.plan(id)
    if (json) {
      if (plan.refused) process.exitCode = 1
      return sayJson({ frame: id, picture, fullPicture, ...plan, next: WAYS_ON[plan.refused?.code] ?? [] })
    }
    showPlan(id, plan)
    if (plan.refused) throw new LastGoodTakeError(plan.refused.code, plan.refused.message)
    if (!plan.write.length && !plan.remove.length) return
    if (!process.stdin.isTTY) return say(`\nNothing has changed yet. To go back: lastgoodtake back ${id} --confirm ${plan.digest}`)
    if ((await ask('\nType yes to go back: ')) !== 'yes') return say('Nothing was changed.')
    digest = plan.digest
  }
  const { before, leftAlone, dependencies } = await store.goBack(id, digest)
  const next = nextSteps(dependencies, forAgent)
  if (json) return sayJson({ frame: id, picture, fullPicture, before, leftAlone, dependencies, next })
  say(`The files are back as they were in frame ${id}. To return to where you were: lastgoodtake back ${before}`)
  list('These are left alone:', leftAlone.map(withReason))
  next.forEach(say)
}

async function film(store, args) {
  if (args[0] === '--save' && args.length <= 2 && !args[1]?.startsWith('-')) return say(`Saved: ${plain(keepFilm(store, args[1]))}`)
  if (args.some((arg) => arg !== '--prompts')) throw new LastGoodTakeError('usage', USAGE)
  const prompts = args.length > 0
  const camera = await openCamera().catch((error) => {
    if (error.code !== 'NO_CHROME') throw error
    throw new LastGoodTakeError('no-chrome', `${error.message} A film needs one of them. Your frames are safe.`)
  })
  say('Making the film. It takes a moment.')
  let made
  try {
    made = await makeFilm(store, { camera, prompts })
  } finally {
    await camera.close()
  }
  say(`The film is ${Math.round(made.seconds)} seconds long. ${prompts ? 'It shows your prompts.' : 'Your prompts are not in it. To show them: lastgoodtake film --prompts'}`)
  say(`Watch it: ${plain(made.path)}`)
  if (!process.stdin.isTTY) return say('Nothing is saved yet. To save it: lastgoodtake film --save')
  watchFilm(made.path)
  if ((await ask('Watched it? Type yes to save it: ')) !== 'yes') return say('Nothing was saved. To save it later: lastgoodtake film --save')
  say(`Saved: ${plain(keepFilm(store))}`)
}

async function forget(store) {
  say(`This deletes all ${plural(store.frames().length, 'frame')} of ${store.root}, with their pictures and the recovery folder.`)
  say('The project itself is not touched.')
  if ((await ask('Type yes to delete: ')) !== 'yes') return say('\nNothing was deleted.')
  await store.forget()
  say('\nLast Good Take holds nothing for this project any more.')
}

function readOptions(args) {
  const options = { url: null, page: null, offline: false, open: true }
  const rest = [...args]
  while (rest[0]?.startsWith('-')) {
    const [name, value] = rest.shift().split(/=(.*)/s)
    if (name === '--offline') options.offline = true
    else if (name === '--no-open') options.open = false
    else if (name === '--url' || name === '--page') options[name.slice(2)] = value ?? rest.shift() ?? ''
    else throw new LastGoodTakeError('usage', USAGE)
  }
  if (options.url !== null && !isLoopback(options.url)) {
    throw new LastGoodTakeError('usage', 'Give an address on this computer, for example: lastgoodtake --url http://localhost:3000')
  }
  if (options.page !== null && !/^\/(?!\/)/.test(options.page)) {
    throw new LastGoodTakeError('usage', 'Give the page as a path, for example: lastgoodtake --page /pricing npm run dev')
  }
  return { ...options, command: rest }
}

function openBrowser(url) {
  const [command, ...args] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : ['xdg-open', url]
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref()
}

async function findPage(root) {
  const found = await findDevServer(root)
  if (found) return { url: found }
  const folder = [process.cwd(), root].find((place) => fs.existsSync(path.join(place, 'index.html')))
  if (folder) return serveStatic(folder)
  const how = 'Start it together with your dev server, for example: lastgoodtake npm run dev\nOr give its address, for example: lastgoodtake --url http://localhost:3000'
  if (!process.stdin.isTTY) throw new LastGoodTakeError('no-page', `Last Good Take found no dev server of this project.\n${how}`)
  const url = (await ask('Last Good Take found no dev server of this project. What is the address of your app? ')).trim()
  if (!isLoopback(url)) throw new LastGoodTakeError('no-page', `That is not an address on this computer.\n${how}`)
  return { url }
}

// Ends when the person stops it. With a dev server, that server decides, and its exit code is ours.
const stopped = () => new Promise((resolve) => {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => resolve(0))
})

// A folder that may not be written, or a full disk. Whatever else goes wrong is a mistake of ours, and stays as it is.
function cannotStart(error) {
  if (!error.syscall) return error
  return new LastGoodTakeError(error.code, `Last Good Take cannot use its folder: ${error.message}. No frames are saved.`, { cause: error })
}

async function watchProject({ command, url, page, offline, open }) {
  const root = await findRoot(process.cwd())
  const dev = command.length ? runDev(command, root) : null
  dev?.catch(() => {})
  // A command that does not exist says so at once, before a frame is taken for it.
  if (dev) await Promise.race([dev, wait(300)])
  let ended = null
  dev?.then(({ done }) => done).then((code) => { ended = code })

  let session
  try {
    session = await openSession(root, { offline, page })
  } catch (cause) {
    const error = cannotStart(cause)
    if (!dev) throw error
    if (error.name !== 'LastGoodTakeError') console.error(error)
    // The dev server is what the person came for, so it goes on.
    say(plainLines(error.code === 'locked'
      ? `${error.message} That one takes the pictures, and this one only runs your command.`
      : `\n${error.message} Your command goes on without Last Good Take.`))
    process.exitCode = await (await dev).done
    return
  }
  const sheet = await serveSheet(session)
  let site = null
  try {
    shareAddress(session, sheet.url)
    say(`\nContact sheet: ${sheet.url}`)
    say('Last Good Take sends your code, prompts and pictures nowhere. Your page still loads whatever it normally loads.\n')
    if (open) openBrowser(sheet.url)
    if (dev) {
      if (url) session.setUrl(url)
      const server = await dev
      if (!url && server.url) session.setUrl(server.url)
      if (!url && !server.url && ended === null) {
        session.setProblem(`No web page was found from "${command.join(' ')}". Stop it, and start again with the address of your app: lastgoodtake --url http://localhost:3000 ${command.join(' ')}`)
      }
      process.exitCode = await server.done
    } else {
      const stop = stopped()
      site = url ? { url } : await findPage(root)
      session.setUrl(site.url)
      say(`Watching ${plain(root)}, with its page at ${site.url}\nPress Ctrl+C to stop.`)
      process.exitCode = await stop
    }
  } finally {
    forgetAddress(session.dir)
    await sheet.close()
    const finished = await session.close()
    await site?.close?.()
    // A frame that is cut off here leaves nothing behind that the next start does not understand.
    if (!finished) process.exit()
  }
}

const commands = { save, frames, back, film, forget }
// These work beside a running session, by asking it.
const ASK_THE_SESSION = ['frames', 'back']
const wantsJson = ([name, ...args]) => ASK_THE_SESSION.includes(name) && args.includes('--json')

async function openProject(name) {
  let store
  try {
    store = await openStore(process.cwd(), { onProgress })
  } catch (error) {
    const session = error.code === 'locked' && ASK_THE_SESSION.includes(name) && reachSession(await findRoot(process.cwd()), error.pid)
    if (!session) throw cannotStart(error)
    return session
  }
  // Whoever holds the lock knows that no session runs, so an address found now is what a crash left.
  forgetAddress(store.dir)
  return {
    ...store,
    list: () => listFrames(store),
    async goBack(id, digest) {
      const { before, leftAlone, dependencies } = await store.goBack(id, digest)
      return { before: before.id, leftAlone, dependencies }
    },
    async resolve(choice) {
      const journal = store.unfinished()
      const { leftAlone } = await store.resolve(choice)
      if (choice === 'putback') return { leftAlone }
      const { frame, before } = journal
      return { frame, before, leftAlone, dependencies: (await store.plan(before)).dependencies }
    },
  }
}

function demo(args) {
  if (args.some((word) => word !== '--no-open')) throw new LastGoodTakeError('usage', USAGE)
  return runDemo({ openSheet: args.length ? () => {} : openBrowser })
}

async function main(words) {
  const json = wantsJson(words)
  const [name, ...args] = json ? words.filter((word) => word !== '--json') : words
  if (['--help', '-h', 'help'].includes(name)) return say(USAGE)
  if (name === 'demo') return demo(args)
  if (!Object.hasOwn(commands, name ?? '')) return watchProject(readOptions(name === undefined ? [] : [name, ...args]))
  const store = await openProject(name)
  try {
    await commands[name](store, args, json)
  } finally {
    await store.close()
  }
}

main(process.argv.slice(2)).catch((error) => {
  const json = wantsJson(process.argv.slice(2))
  if (error.name !== 'LastGoodTakeError') {
    if (!json) throw error
    console.error(error)
  }
  process.exitCode = 1
  const next = WAYS_ON[error.code] ?? []
  if (json) {
    return sayJson({ error: { code: error.code ?? null, message: error.message }, leftAlone: error.leftAlone ?? [], next })
  }
  console.error(plainLines(error.message))
  if (error.code === 'NO_COMMAND') console.error(`\n${USAGE}`)
  for (const line of next) console.error(line)
  if (error.leftAlone) list('These are left alone:', error.leftAlone.map(withReason))
})
