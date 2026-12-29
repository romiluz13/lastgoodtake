import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { openCamera } from './camera.js'
import { cardsOf, FREE, waitAfter } from './cards.js'
import { looksSame } from './compare.js'
import { LastGoodTakeError } from './errors.js'
import { makeFilm } from './film.js'
import { activePrompts } from './prompts.js'
import { openRetry } from './retry.js'
import { projectGit } from './store/git.js'
import { openStore } from './store.js'
import { isIgnored, watch } from './watch.js'

const NO_CHROME = 'Chrome or Chromium was not found, so there are no pictures. Your files are still saved. Install Google Chrome, then start Last Good Take again.'
const WRITES_ITSELF = 'Files change every time the page is opened, as if the page itself writes to them, so Last Good Take cannot tell which files a picture shows. It waits longer and longer before it tries again.'
const FILLS_THE_STORE = 'Files changed after each of the last pictures, as if your app itself writes into the project. Last Good Take has stopped taking pictures, so that they do not fill your disk. Your files are still saved. It takes pictures again when you or your agent change a file.'
const FULL = 'Last Good Take holds 5 GB for this project, so it has stopped saving new frames. Going back still works. To make room, stop Last Good Take and run: lastgoodtake forget. That deletes every frame of this project.'
const TOO_LARGE = 'The first frame alone passes the 5 GB that Last Good Take keeps for a project, so no more frames are saved. Going back still works. Deleting the frames would not help: this project is too large for Last Good Take.'
const MOST = 5e9
// Reading the size of a full store takes a moment, and between two looks it cannot grow by much.
const MEASURE_EVERY = 60_000
// While a frame waits, a new prompt is looked for this often, so that what was there before it is not lost.
const LISTEN_EVERY = 1000
// Files that stay as they are for this long are finished, and do not wait any more.
const FINISHED = 10_000
const LONGEST_CLOSE = 2000
// On a busy computer macOS does not report every change.
const LOOK_EVERY = 15_000
// So few files, changed again and again, wait also without the rhythm of an app. No more than these are named.
const FEW = 3
const NOTICES = { waits: WRITES_ITSELF, stopped: FILLS_THE_STORE }

const listed = (names) => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)
const rewritten = ({ always, untracked }) => {
  const named = always.length > FEW ? `${always.slice(0, FEW).join(', ')} and ${always.length - FEW} more` : listed(always)
  return `${named} ${always.length < 2 ? 'changes' : 'change'} again and again, as if your app writes there. While it writes every few seconds, Last Good Take saves frames further apart, up to 2 minutes.${
    untracked.length ? ` If it does, you can add ${listed(untracked)} to .gitignore, and frames leave ${untracked.length < 2 ? 'it' : 'them'} out.` : ''}`
}

// A timer keeps its rhythm. People and agents do not.
function isSteady(times) {
  const gaps = times.slice(1).map((time, index) => time - times[index]).sort((a, b) => a - b)
  const middle = gaps[gaps.length >> 1]
  return gaps.length === FREE && gaps.filter((gap) => Math.abs(gap - middle) < middle * 0.15).length >= FREE - 2
}

// The file can belong to a repository inside the project.
async function isTracked(root, name) {
  const parts = name.split('/')
  for (let i = 0; i < parts.length; i += 1) {
    const { stdout } = await projectGit(path.join(root, ...parts.slice(0, i)), ['--literal-pathspecs', 'ls-files', '-z', '--', parts.slice(i).join('/')])
    if (stdout.length) return true
  }
  return false
}

const pathOf = (address) => {
  const { pathname, search } = new URL(address)
  return pathname + search
}

/** The frames of an open store, with the places of their pictures, for the command to show. */
export const listFrames = (store) => ({
  frames: store.frames().map(({ id, at, branch, back, prompt, agent, page, state, reason, shot, full }) => ({
    id, at, branch, back, prompt, agent, page, state, reason,
    picture: shot ? store.shotPath(id) : null,
    fullPicture: full ? store.fullPath(id) : null,
  })),
  size: store.size(),
})

/**
 * Watches one project: a frame whenever its files go quiet, a picture for each frame, and going back.
 * `state()` is all that the contact sheet shows. `subscribe(fn)` calls `fn` whenever it changes.
 */
export async function openSession(folder, { home, homes, chrome, offline, page: asked = null, quiet = 1200, max, most = MOST, lookEvery = LOOK_EVERY } = {}) {
  const listeners = new Set()
  const tell = () => { for (const listener of listeners) listener() }

  let progress = null
  const store = await openStore(folder, {
    home,
    onProgress(done, total) {
      progress = store?.frames().length || done === total ? null : { done, total }
      tell()
    },
  })

  let url = null
  let page = asked
  // A promise, because a picture and a film may ask for it at the same moment, and there is only one.
  let camera = null
  let noChrome = false
  let problem = null
  let saveError = null
  let pictureError = null
  let result = null
  let saving = false
  let shooting = null
  // When a file was last seen to be gone. One that came and went during a picture leaves no other trace.
  let vanished = 0
  // While files go back, the sheet stays as it was: its newest frame is the one that is being left.
  let leaving = null
  let closed = false
  let closing = false
  // Files that changed and have no frame yet: what they were when last seen, since when, and when to look again.
  let held = null
  let heldSince = 0
  let heldTimer = null
  let lookTimer = null
  // When something in the folder last changed, and when the files were last read.
  let touched = 0
  let looked = 0
  // What changed before each of the last frames, which files are in all of them, and for how many frames that has been so.
  const noHabit = { recent: [], always: [], times: 0, app: false, untracked: [] }
  let habit = noHabit
  // When the files were written, for the last changes that were seen.
  let writes = []
  // What to say when the store holds as much as it may.
  let full = null
  let measured = 0
  const retry = openRetry({ quiet, again: () => settle() })
  const looks = new Map()
  // Whether the page looks as it did, for frames taken after going back.
  const looksBack = new Map()

  // The files are read or moved by one task at a time. Taking a picture is left out, so going back never waits for one.
  let queue = Promise.resolve()
  const inTurn = (task) => {
    const done = queue.then(task)
    queue = done.catch(() => {})
    return done
  }

  const newest = () => store.frames().at(-1)
  // While going back runs, its journal is there as if it had been interrupted.
  const interrupted = () => (leaving === null ? store.unfinished() : null)

  const find = (id) => store.frames().find((frame) => frame.id === id)
  const leadsTo = (asked, shown) => store.frames().some((frame) => frame.asked === asked && frame.page === shown)
  const placeOf = (frame) => (frame.full ? store.fullPath(frame.id) : store.shotPath(frame.id))
  // Null when somebody deleted the file, for example to make room.
  function pictureOf(frame) {
    try {
      return fs.readFileSync(placeOf(frame))
    } catch (cause) {
      if (cause.code === 'ENOENT') return null
      throw cause
    }
  }
  const shotBefore = (id, page) => store.frames().findLast((frame) => frame.id < id && frame.shot && frame.page === page)

  // A frame marked the same shares its look with the one before it.
  function lookOf(frame) {
    if (!looks.has(frame.id)) {
      const before = frame.state === 'same' && shotBefore(frame.id, frame.page)
      looks.set(frame.id, before ? lookOf(before) : { frame, size: fs.statSync(placeOf(frame), { throwIfNoEntry: false })?.size })
    }
    return looks.get(frame.id)
  }

  function digestOf(look) {
    const picture = look.digest ? null : pictureOf(look.frame)
    look.digest ??= picture ? createHash('sha1').update(picture).digest('hex') : Symbol('missing')
    return look.digest
  }

  // Pictures are read only when their sizes agree: after weeks there are thousands of them.
  function looksAlike(one, two) {
    if (!one.shot || !two.shot || one.page !== two.page) return false
    const [a, b] = [lookOf(one), lookOf(two)]
    return a === b || (a.size === b.size && digestOf(a) === digestOf(b))
  }

  // A prompt sent before the last going back is not what the files are being changed for now.
  function label() {
    const prompts = activePrompts(store.root, { homes })
    const all = store.frames()
    const lastBack = all.findLastIndex((frame) => frame.back !== null)
    const old = new Set(all.slice(0, lastBack + 1).map((frame) => frame.promptId))
    const [prompt] = prompts.filter((entry) => !old.has(entry.id))
    if (!prompt) return {}
    return {
      promptId: prompt.id,
      prompt: prompt.text,
      agent: [...new Set(prompts.map((entry) => entry.agent))].join(' and '),
      sessions: prompts.length,
    }
  }

  // A file dated in the future hides when the others were written. Then `otherwise` has to do.
  const writtenAt = (seen, otherwise) => (seen.newest > Date.now() ? otherwise : seen.newest)

  const samePrompt = (last, words) => last.back === null && last.promptId === (words.promptId ?? null)

  function waitLeft(last) {
    const passed = Date.now() - Date.parse(last.at)
    const inCard = cardsOf(store.frames()).find((card) => card.now).frames.length
    const inHabit = habit.app || habit.always.length <= FEW ? FREE - 1 + habit.times : 0
    return passed < 0 ? 0 : waitAfter(Math.min(inHabit, inCard)) - passed
  }

  function isHabit(changed) {
    const always = new Set(habit.always)
    return changed.every((name) => always.has(name))
  }

  function hold(tree, left) {
    held = tree
    heldTimer = setTimeout(settle, Math.max(0, Math.min(left, heldSince + FINISHED - Date.now(), LISTEN_EVERY)))
  }

  async function changedSince(last) {
    const { write, remove } = await store.plan(last.id)
    return [...write, ...remove]
  }

  async function learnHabit(changed) {
    const recent = [...habit.recent, changed].slice(-FREE)
    const sets = recent.map((names) => new Set(names))
    const always = recent.length < FREE ? [] : changed.filter((name) => sets.every((names) => names.has(name)))
    if (!always.length) {
      habit = { ...noHabit, recent }
      return
    }
    const app = habit.app || isSteady(writes) || retry.notice !== null
    const named = app ? always.slice(0, FEW) : []
    const tracked = await Promise.all(named.map((name) => isTracked(store.root, name)))
    habit = { recent, always, times: habit.times + 1, app, untracked: named.filter((_, index) => !tracked[index]) }
  }

  function isFull() {
    if (Date.now() - measured > MEASURE_EVERY) {
      measured = Date.now()
      full = store.size() < most ? null : full ?? (store.frames().length === 1 ? TOO_LARGE : FULL)
    }
    return full !== null
  }

  // The watcher has said nothing, and still the files are not those of the newest frame.
  async function differsUnheard() {
    if (closing || held || touched > looked || store.unfinished() || !newest()) return false
    looked = Date.now()
    if ((await store.look()).tree === newest().tree) return false
    return (await changedSince(newest())).some((name) => !isIgnored(name))
  }

  async function lookAround() {
    const differs = await inTurn(differsUnheard).catch(() => false)
    // The report can still be on its way. Then the change takes the normal way.
    if (differs) await wait(quiet, null, { ref: false })
    if (differs && touched <= looked) await settle(undefined, true)
    lookLater()
  }

  function lookLater() {
    if (!closing) lookTimer = setTimeout(lookAround, lookEvery)
  }

  // `unheard` files were written at a time that says nothing about who wrote them.
  async function save(always = () => false, unheard = false) {
    if (closed || store.unfinished()) return
    clearTimeout(heldTimer)
    saving = true
    tell()
    try {
      const last = newest()
      let words = label()
      const waited = held
      let tree = null
      if (last && !always(last)) {
        const left = waitLeft(last)
        const waiting = () => left > 0 && !closing && samePrompt(last, words) && Date.now() - heldSince < FINISHED
        if (waited && touched < looked && waiting()) return hold(waited, left)
        looked = Date.now()
        const seen = await store.look()
        tree = seen.tree
        saveError = null
        if (tree === last.tree) {
          held = null
          return
        }
        if (tree !== waited) {
          heldSince = Date.now()
          if (!unheard) {
            writes = [...writes, writtenAt(seen, touched)].slice(-FREE - 1)
            retry.filesChanged(writes.at(-1))
          }
        }
        const changed = await changedSince(last)
        if (waiting() && isHabit(changed)) return hold(tree, left)
        // Nothing changed since the new prompt came, so these files are the work of the old one.
        if (tree === waited) words = last
        if (samePrompt(last, words)) await learnHabit(changed)
        else habit = noHabit
      }
      if (last && isFull()) {
        held = tree
        return
      }
      const { promptId, prompt, agent, sessions } = words
      const frame = await store.save({ promptId, prompt, agent, sessions, page: page ?? '/' })
      held = null
      if (frame.promptId && frame.promptId !== last?.promptId) {
        retry.reset()
        result = null
      }
      saveError = null
    } finally {
      saving = false
      progress = null
      tell()
    }
  }

  const wantsPicture = (frame) => !closed && url && !noChrome && frame && !frame.shot && !retry.holds && !held

  function readyCamera() {
    if (closed) throw new LastGoodTakeError('closed', 'Last Good Take has stopped.')
    if (!camera) {
      const mine = openCamera({ chrome, offline })
      camera = mine
      mine.catch(() => { if (camera === mine) camera = null })
    }
    return camera
  }

  // Chrome can crash or be closed by the computer. A new one gets one more try.
  async function withCamera(run) {
    const first = readyCamera()
    const ready = await first
    try {
      return await run(ready)
    } catch (cause) {
      if (closed || cause instanceof LastGoodTakeError) throw cause
      if (camera === first) camera = null
      await ready.close().catch(() => {})
      return run(await readyCamera())
    }
  }

  // Keeps the picture only if the files were the frame's own from before the shot until after it.
  // Says whether it is worth another look at once.
  async function judge({ frame, view, same, since, second }) {
    const seen = await store.look()
    if (seen.tree !== frame.tree || writtenAt(seen, 0) >= since) {
      await store.attachShot(frame.id, null, 'nopicture', { reason: 'Files changed while this picture was taken.' })
      return retry.spoiled({ lookAgain: seen.tree === frame.tree })
    }
    // Only one more look, because a database can make and remove a file of its own on every visit. So a picture can
    // still show a file that came and went during both looks, and that going back does not return.
    if (!second && vanished >= since) return true
    if (!view.image) {
      await store.attachShot(frame.id, null, 'broken', { reason: view.reason })
      retry.unanswered()
      return false
    }
    retry.kept()
    const state = !view.ok ? 'broken' : !view.settled ? 'moving' : same ? 'same' : 'ok'
    await store.attachShot(frame.id, view.image, state, { full: view.full, reason: view.reason, page: pathOf(view.finalUrl) })
    return false
  }

  const seesSame = (one, two) => withCamera((ready) => looksSame(ready, one, two)).catch(() => false)

  async function sameAsBefore(frame, view) {
    const before = view.image && shotBefore(frame.id, pathOf(view.finalUrl))
    const picture = before && pictureOf(before)
    return Boolean(picture) && seesSame(picture, view.full ?? view.image)
  }

  async function compareWithChosen(frame) {
    const [chosen, after] = [find(frame.back), find(frame.id)]
    if (!chosen.shot || !after.shot || chosen.page !== after.page) return
    const [one, two] = [pictureOf(chosen), pictureOf(after)]
    const same = looksAlike(chosen, after) || (one && two && await seesSame(one, two))
    looksBack.set(after.id, one && two ? (same ? 'same' : 'different') : null)
  }

  async function visit(frame) {
    retry.visit()
    try {
      // The first frame can be older than the address of the app.
      const address = new URL(frame.back === null ? page : frame.page, url).href
      return await withCamera((ready) => ready.shoot(address))
    } finally {
      retry.visited()
    }
  }

  // Answers with the last frame it looked at.
  async function photographAll() {
    let last = null
    let again = false
    for (let frame = newest(); wantsPicture(frame) && (again || frame.id !== last); frame = newest()) {
      const since = Date.now()
      const view = await visit(frame)
      if (closed) return last
      pictureError = null
      const same = await sameAsBefore(frame, view)
      again = await inTurn(() => judge({ frame, view, same, since, second: frame.id === last }))
      last = frame.id
      if (frame.back !== null) await compareWithChosen(frame)
      tell()
    }
    return last
  }

  function photograph() {
    if (!shooting && wantsPicture(newest())) {
      shooting = photographAll()
        .catch((cause) => {
          if (closed) return
          if (cause.code === 'NO_CHROME') noChrome = true
          else {
            pictureError = `No picture: ${cause.message}`
            retry.unanswered()
          }
          return newest().id
        })
        .then((last) => {
          shooting = null
          tell()
          if (newest().id !== last) photograph()
        })
    }
    tell()
  }

  // The picture is not waited for, so files that change while it is taken still become a frame.
  async function settle(always, unheard) {
    try {
      await inTurn(() => save(always, unheard))
      photograph()
    } catch (cause) {
      if (closed) return
      saveError = cause.message
      if (!(cause instanceof LastGoodTakeError)) console.error(cause)
      tell()
    }
  }

  // The state that was left is usually the newest frame again, so its picture is already there.
  async function passPictureOn(from, to) {
    if (!from?.shot || from.tree !== to.tree || from.page !== to.page) return
    const full = from.full ? fs.readFileSync(store.fullPath(from.id)) : null
    await store.attachShot(to.id, fs.readFileSync(store.shotPath(from.id)), from.state, { full, reason: from.reason })
  }

  function goBack(id, digest) {
    return inTurn(async () => {
      const left = newest()
      leaving = left.id
      held = null
      let done
      try {
        done = await store.goBack(id, digest)
        // The files are back by now. A picture that cannot be read is not worth an error.
        await passPictureOn(left, done.before).catch(() => {})
      } finally {
        leaving = null
        if (!done) tell()
      }
      retry.reset()
      result = { kind: 'back', frame: id, before: done.before.id, after: done.frame.id, dependencies: done.dependencies, leftAlone: done.leftAlone }
      tell()
    }).then(() => { photograph() })
  }

  function resolve(choice) {
    return inTurn(async () => {
      const journal = store.unfinished()
      const { leftAlone } = await store.resolve(choice)
      const dependencies = choice === 'finish' && (await store.plan(journal.before)).dependencies
      result = choice === 'putback'
        ? { kind: 'putback', leftAlone }
        : { kind: 'back', frame: journal.frame, before: journal.before, after: newest().id, dependencies, leftAlone }
      tell()
    }).then(() => { settle() })
  }

  async function setPage(wanted) {
    const there = url && typeof wanted === 'string' && wanted.startsWith('/') && URL.canParse(wanted, url) ? new URL(wanted, url) : null
    if (!there || there.origin !== new URL(url).origin) {
      throw new LastGoodTakeError('usage', 'Type a path on this app, such as /pricing.')
    }
    page = there.pathname + there.search
    retry.reset()
    await inTurn(() => save(() => true))
    photograph()
  }

  async function film(options) {
    return withCamera((ready) => makeFilm(store, { camera: ready, prompts: options?.prompts === true }))
  }

  function status() {
    if (interrupted()) return 'unfinished'
    if (saving) return 'saving'
    if (shooting) return 'photographing'
    if (!url && !noChrome && !problem) return 'waiting'
    return 'watching'
  }

  function describeResult() {
    if (result?.kind !== 'back') return result
    const [chosen, after] = [find(result.frame), find(result.after)]
    if (wantsPicture(newest()) && newest().id === after.id && !after.reason && !pictureError) return { ...result, looks: 'pending' }
    if (!chosen.shot || !after.shot || chosen.page !== after.page) return { ...result, looks: null }
    return { ...result, looks: looksBack.has(after.id) ? looksBack.get(after.id) : 'pending' }
  }

  const slim = ({ id, at, tree, page: shown, shot, full, state, reason, back }) => ({ id, at, tree, page: shown, shot, full, state, reason, back })

  function state() {
    const unfinished = interrupted()
    const last = leaving ?? (unfinished ? unfinished.before - 1 : Infinity)
    const all = store.frames().filter((frame) => frame.id <= last)
    let before = null
    const cards = cardsOf(all).map((card) => {
      const cover = card.frames.find((frame) => frame.id === card.cover)
      const same = before !== null && looksAlike(before, cover)
      if (!card.aside) before = cover
      return { ...card, prompt: card.prompt?.slice(0, 2000) ?? null, same, frames: card.frames.map(slim) }
    })
    return {
      project: path.basename(store.root),
      url,
      pictures: !noChrome,
      page: page ?? '/',
      // The files are already newer than the newest frame.
      behind: held !== null,
      status: status(),
      progress,
      notice: [noChrome ? NO_CHROME : NOTICES[retry.notice], habit.app && rewritten(habit)].filter(Boolean).join(' ') || null,
      error: saveError ?? full ?? problem ?? pictureError,
      unfinished: unfinished && { frame: unfinished.frame, before: unfinished.before },
      cards,
      skipped: (all.at(-1)?.skipped ?? []).filter((entry) => entry.tracked).map(({ path: name, why }) => ({ path: name, why })),
      result: describeResult(),
    }
  }

  if (chrome === null) noChrome = true
  const watcher = watch(store.root, {
    quiet,
    max,
    onChange(name) {
      touched = Date.now()
      if (name && !fs.existsSync(path.join(store.root, name))) vanished = Date.now()
    },
  }, () => settle())
  settle()
  lookLater()

  return {
    root: store.root,
    dir: store.dir,
    state,
    list: () => listFrames(store),
    plan: store.plan,
    goBack,
    resolve,
    setPage,
    film,
    frame: find,
    shotPath: store.shotPath,
    fullPath: store.fullPath,
    dismiss() {
      result = null
      tell()
    },
    setUrl(address) {
      if (!address) return
      url = address
      page ??= pathOf(address)
      problem = null
      // The last run can have photographed another page of the same files.
      settle((last) => !noChrome && last.shot && last.page !== page && !leadsTo(page, last.page))
    },
    setProblem(message) {
      problem = message
      tell()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // False when saving what has no frame yet takes too long. It goes on, and only the end of the process stops it.
    async close() {
      closing = true
      clearTimeout(lookTimer)
      const unsaved = held !== null || touched > looked
      const slow = unsaved && await Promise.race([inTurn(() => save()).catch(() => {}), wait(LONGEST_CLOSE, true, { ref: false })]) === true
      // Files on the move always arrive first.
      const late = slow && leaving === null && !store.unfinished()
      closed = true
      retry.stop()
      watcher.close()
      if (!late) await queue
      retry.stop()
      clearTimeout(heldTimer)
      const last = await camera?.catch(() => null)
      await last?.close()
      if (late) return false
      await shooting
      await store.close()
      return true
    },
  }
}
