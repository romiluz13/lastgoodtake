import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { LastGoodTakeError } from '../errors.js'
import { lstat, plain, readJson, writeJson } from './files.js'
import { MOVING_FOLDER } from './list.js'
import { carry, discardFolder, fold, keepMoved, NewWork, prepareFolder, removeIfEmpty, writeVersion } from './moves.js'
import { comparePlan, sameVersion } from './plan.js'
import { comparePosition } from './position.js'
import { visibleAgain, visibleNote } from './rules.js'
import { readEntry } from './scan.js'

const BUSY_MS = 5000
const HALFWAY =
  'Last Good Take stopped halfway through going back. Nothing was lost. Finish going back, or put everything as it was.'

const NO_PERMISSION = new Set(['EACCES', 'EPERM', 'EROFS'])
const DISK_FULL = new Set(['ENOSPC', 'EDQUOT'])

// Finish cannot begin here, and its message already says what to do.
class Refused extends LastGoodTakeError {}

function reason(error) {
  if (error instanceof LastGoodTakeError) return error.message.replace(/\.$/, '')
  if (error instanceof NewWork) return `${plain(error.path)} changed`
  if (DISK_FULL.has(error.code)) return 'the disk is full'
  const at = error.path ? ` ${plain(String(error.path))}` : ''
  if (NO_PERMISSION.has(error.code)) return `Last Good Take has no permission to change${at || ' a file'}`
  return at ? `the computer could not use${at}` : 'something unexpected went wrong'
}

export function openBack({ root, dir, repo, frames, now, onStep }) {
  const recovery = path.join(dir, 'recovery')
  const journalFile = path.join(dir, 'journal.json')
  fs.mkdirSync(recovery, { recursive: true, mode: 0o700 })

  const unfinished = () => (fs.existsSync(journalFile) ? readJson(journalFile) : null)

  function refuseHalfway() {
    if (unfinished()) throw new LastGoodTakeError('unfinished', HALFWAY)
  }

  // A kill before the journal was written leaves copies from the store and nothing of the project's.
  function sweep() {
    const parent = path.join(root, MOVING_FOLDER)
    for (const name of fs.readdirSync(recovery)) {
      if (fs.existsSync(path.join(recovery, name, 'journal.json'))) continue
      // Only a name that the store knows is ours; anything else there belongs to the person.
      if (lstat(parent)?.isDirectory() && lstat(path.join(parent, name))?.isDirectory()) {
        discardFolder(path.join(parent, name))
        removeIfEmpty(parent)
      }
      discardFolder(path.join(recovery, name))
    }
  }
  if (!unfinished()) sweep()

  async function compare(frame, seen) {
    const compared = comparePlan(root, frame, await frames.files(frame), seen)
    const { refused, notes } = await comparePosition(root, frame)
    const lastBack = frames.list().findLast((entry) => entry.back !== null)
    const quietSince = Math.max(now() - BUSY_MS, lastBack ? Date.parse(lastBack.at) : 0)
    const open = unfinished() && { code: 'unfinished', message: HALFWAY }
    const busy = seen.newest > quietSince && { code: 'busy', message: 'Your agent is still working. Stop it first.' }
    compared.plan.refused = open || refused || busy || compared.plan.refused
    compared.plan.notes = notes
    return compared
  }

  async function plan(id) {
    const seen = await frames.look()
    const { items, plan: shown } = await compare(frames.find(id), seen)
    const visible = await visibleAgain(root, { dir, repo, items, seen })
    if (visible.length) shown.notes.push(visibleNote(visible))
    return shown
  }

  function check(plan, digest) {
    if (plan.refused) throw new LastGoodTakeError(plan.refused.code, plan.refused.message)
    if (plan.digest !== digest) {
      throw new LastGoodTakeError('changed', 'Files changed since this list was made. Nothing was moved. Look at the new list first.')
    }
  }

  function halfway(journal, cause) {
    // On another disk the files are first beside the project, and then come to the store one by one.
    const places = [...new Set([journal.base, path.join(recovery, journal.name)])].map((folder) => path.join(folder, 'old'))
    const kept = places.filter((folder) => lstat(folder) && fs.readdirSync(folder).length).join(' and ')
    const where = kept && `The files that were in the project before are kept in ${kept}. `
    const message =
      `Last Good Take stopped after files had moved: ${reason(cause)}. ${where}` +
      'Nothing was lost. Put that right, then finish going back, or put everything as it was.'
    return new LastGoodTakeError('unfinished', message, { cause })
  }

  async function goBack(id, digest) {
    let ready
    try {
      ready = await start(id, digest)
    } catch (cause) {
      if (cause instanceof LastGoodTakeError) throw cause
      throw new LastGoodTakeError('store', `Going back could not start: ${reason(cause)}. Nothing was moved.`, { cause })
    }
    const { journal, before, dependencies } = ready
    let found
    try {
      await onStep?.('journal written')
      found = await carry(journal, { root, repo, forward: true, strict: true, onStep })
    } catch (error) {
      await stop(journal, error)
    }
    try {
      return { before, ...(await arrive(journal, found)), dependencies }
    } catch (cause) {
      throw halfway(journal, cause)
    }
  }

  async function start(id, digest) {
    const frame = frames.find(id)
    check((await compare(frame, await frames.look())).plan, digest)
    const { frame: before, seen } = await frames.take({ page: frame.page })
    const { items, oldFolders, newFolders, plan } = await compare(frame, seen)
    check(plan, digest)

    const name = `${before.id}-to-${id}-${randomBytes(4).toString('hex')}`
    prepareFolder(path.join(recovery, name))
    const base = movingFolder(name)
    const journal = { name, frame: id, before: before.id, base, items, oldFolders, newFolders, leftAlone: plan.leftAlone }
    await prepare(journal)
    writeJson(journalFile, journal)
    return { journal, before, dependencies: plan.dependencies }
  }

  // Moving is only safe within one disk, so a project on another disk gets a folder of its own there.
  function movingFolder(name) {
    if (fs.statSync(root).dev === fs.statSync(dir).dev) return path.join(recovery, name)
    const parent = path.join(root, MOVING_FOLDER)
    const stat = lstat(parent)
    if (stat && !stat.isDirectory()) {
      throw new LastGoodTakeError('blocked', `Last Good Take needs a folder named ${MOVING_FOLDER} in this project, and something else has that name. Move it, then go back.`)
    }
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
    return path.join(parent, name)
  }

  // Everything that is needed is on the project's disk before the first file moves.
  async function prepare({ base, items }) {
    const had = new Set(items.filter((item) => item.was).map((item) => item.was.sha))
    if ((await repo.missing([...had])).size) {
      throw new LastGoodTakeError('store', `The frame saved just now is not complete in ${dir}, so nothing was moved.`)
    }
    const users = new Map()
    items.forEach((item, index) => {
      if (!item.goal) return
      if (!users.has(item.goal.sha)) users.set(item.goal.sha, [])
      users.get(item.goal.sha).push([index, item.goal])
    })
    try {
      prepareFolder(base)
      tryLink(base)
      await repo.read([...users.keys()], (sha, bytes) => {
        for (const [index, version] of users.get(sha)) writeVersion(path.join(base, 'new', String(index)), version, bytes)
      })
    } catch (error) {
      discardFolder(base)
      if (base.startsWith(root + path.sep)) removeIfEmpty(path.dirname(base))
      throw error
    }
  }

  function tryLink(base) {
    const [one, two] = [path.join(base, 'new', 'one'), path.join(base, 'new', 'two')]
    fs.writeFileSync(one, '')
    try {
      fs.linkSync(one, two)
    } catch {
      throw new LastGoodTakeError('no-links', `The disk that holds ${root} cannot give a file a second name, and Last Good Take needs that to go back safely. Nothing was moved.`)
    }
  }

  async function stop(journal, error) {
    let ended
    try {
      ended = await putBack(journal)
    } catch (cause) {
      throw halfway(journal, cause)
    }
    const why = error instanceof NewWork ? `${plain(error.path)} changed while Last Good Take was going back` : `Going back did not work (${reason(error)})`
    throw new LastGoodTakeError('stopped', `${why}, so it put everything as it was. New work was left where it is.`, { ...ended, cause: error })
  }

  async function putBack(journal) {
    return close(journal, await carry(journal, { root, repo, forward: false, strict: false, onStep }))
  }

  // The files are in place: take the frame that shows it, and list what is not as the frame had it.
  async function arrive(journal, found) {
    const { frame, seen } = await frames.take({
      page: frames.find(journal.frame).page,
      back: journal.frame,
      heldBack: frames.find(journal.before).ignored,
    })
    await onStep?.('frame saved')
    const listed = new Set(found.map((entry) => entry.path))
    const newer = []
    for (const { path: name, goal } of journal.items) {
      if (listed.has(name)) continue
      // A file may have returned to a place that frames do not cover now, so look at the file itself.
      const entry = seen.files.get(name) ?? (goal && (await readEntry(path.join(root, name))))
      const twin = entry && journal.items.some((item) => item.goal && fold(item.path) === fold(name) && sameVersion(entry, item.goal))
      const asPlanned = goal ? entry && sameVersion(entry, goal) : !entry || twin
      if (!asPlanned) newer.push({ path: name, why: 'changed right after it went back' })
    }
    return { frame, ...(await close(journal, [...journal.leftAlone, ...found, ...newer])) }
  }

  async function close(journal, leftAlone) {
    const kept = path.join(recovery, journal.name)
    const recovered = await keepMoved(journal, { root, kept, onStep })
    if (journal.base !== kept) removeIfEmpty(path.dirname(journal.base))
    await onStep?.('moved files kept')
    // For a person who opens this folder. Until the journal is closed, every new try writes it again.
    const named = recovered.map(({ path: name, at }) => `${path.relative(kept, at)}  ${plain(name)}\n`)
    fs.writeFileSync(path.join(kept, 'files.txt'), named.join(''), { mode: 0o600 })
    await onStep?.('kept files named')
    fs.renameSync(journalFile, path.join(kept, 'journal.json'))
    await onStep?.('journal closed')
    const moved = (file) => path.join(kept, path.relative(journal.base, file))
    return { leftAlone: leftAlone.map((entry) => (entry.at ? { ...entry, at: moved(entry.at) } : entry)), recovered }
  }

  async function resolve(choice) {
    const journal = unfinished()
    if (!journal) throw new LastGoodTakeError('nothing-unfinished', 'There is nothing to finish or put back.')
    if (choice !== 'finish' && choice !== 'putback') {
      throw new LastGoodTakeError('usage', `Choose finish or putback, not ${choice}.`)
    }
    try {
      return choice === 'finish' ? await finish(journal) : await putBack(journal)
    } catch (cause) {
      throw cause instanceof Refused ? cause : halfway(journal, cause)
    }
  }

  async function finish(journal) {
    const { refused } = await comparePosition(root, frames.find(journal.frame))
    if (refused) throw new Refused(refused.code, `${refused.message} Or put everything as it was.`)
    const found = await carry(journal, { root, repo, forward: true, strict: false, onStep })
    const { leftAlone, recovered } = await arrive(journal, found)
    return { leftAlone, recovered }
  }

  return {
    goBack,
    resolve,
    unfinished,
    refuseHalfway,
    plan,
  }
}
