import { createHash } from 'node:crypto'
import path from 'node:path'
import { lstat } from './files.js'
import { parents } from './moves.js'

const MANIFESTS = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
])

export const sameVersion = (a, b) => a.type === b.type && a.sha === b.sha && a.perm === b.perm
const byPath = (a, b) => (a.path < b.path ? -1 : 1)

// Why a path was not saved, looking also at the skipped or ignored folders above it.
function reasons({ skipped, ignored }, ignoredWhy) {
  const known = new Map([...ignored.map((name) => [name, ignoredWhy]), ...skipped.map((entry) => [entry.path, entry.why])])
  return (name) => known.get(name) ?? parents(name).map((folder) => known.get(folder + '/')).find(Boolean)
}

/**
 * What going back would do. `goal` holds the frame's files, `seen` what is on disk now.
 * Returns the plan people see, and the items and folders that carry it out.
 */
export function comparePlan(root, frame, goal, seen) {
  const whyNow = reasons(seen, 'Git ignores it')
  const whyThen = reasons(frame, 'Git ignored it')
  const leftAlone = new Map()
  const leave = (name, why) => leftAlone.set(name, { path: name, why })
  let refused = null

  // The same name can be written in two ways (é), and the disk may treat them as one.
  const wanted = new Map()
  for (const [name, version] of goal) {
    const real = seen.files.has(name) ? name : seen.disk.find(name)?.path
    const same = real && real !== name && real.normalize('NFC') === name.normalize('NFC') && seen.files.has(real)
    wanted.set(same ? real : name, version)
  }

  const leaving = []
  for (const [name, was] of seen.files) {
    if (wanted.has(name)) {
      if (!sameVersion(was, wanted.get(name))) leaving.push({ path: name, was, goal: wanted.get(name) })
    } else if (whyThen(name)) leave(name, `the frame did not save it: ${whyThen(name)}`)
    else leaving.push({ path: name, was, goal: null })
  }
  const vacated = new Set(leaving.map((item) => item.path))
  const emptyFolders = new Set()

  function block(name, needed) {
    const why = whyNow(name) ?? leftAlone.get(name)?.why ?? 'Last Good Take did not save it'
    refused ??= {
      code: 'blocked',
      message: `${name} is in the way: this frame needs ${needed}, and Last Good Take will not move ${name} because of this: ${why}. Move it yourself, then go back.`,
    }
  }

  // Everything inside a folder that has to make room for a file must be on its way out.
  function clear(folder, needed) {
    emptyFolders.add(folder)
    const entries = seen.disk.listing(folder)
    if (entries instanceof Error) throw entries
    for (const entry of entries?.values() ?? []) {
      const name = `${folder}/${entry.name}`
      if (entry.isDirectory()) clear(name, needed)
      else if (!vacated.has(name)) block(name, needed)
    }
  }

  // 'free', 'blocked', or 'taken' by a file that stays.
  function room(name) {
    for (const folder of parents(name).reverse()) {
      const stat = lstat(path.join(root, folder))
      if (!stat) return 'free'
      if (stat.isDirectory()) continue
      const real = seen.disk.find(folder)?.path ?? folder
      if (vacated.has(real)) return 'free'
      block(real, `a folder named ${folder}`)
      return 'blocked'
    }
    const stat = lstat(path.join(root, name))
    if (!stat) return 'free'
    const real = seen.disk.find(name)?.path ?? name
    if (stat.isDirectory()) clear(real, `a file named ${name}`)
    else if (!vacated.has(real)) {
      leave(real, whyNow(real) ?? leftAlone.get(real)?.why ?? 'Last Good Take did not save it')
      return 'taken'
    }
    return 'free'
  }

  function roomOrRefuse(name) {
    try {
      return room(name)
    } catch {
      refused ??= {
        code: 'blocked',
        message: `This frame needs ${name}, and its place cannot be read. Allow reading there, then go back.`,
      }
      return 'blocked'
    }
  }

  const arriving = [...wanted]
    .filter(([name]) => !seen.files.has(name))
    .filter(([name]) => roomOrRefuse(name) !== 'taken')
    .map(([name, version]) => ({ path: name, was: null, goal: version }))

  const items = [...leaving, ...arriving].sort(byPath)
  const write = items.filter((item) => item.goal).map((item) => item.path)
  const remove = items.filter((item) => !item.goal).map((item) => item.path)
  for (const { path: name, why } of seen.skipped) if (!leftAlone.has(name)) leave(name, why)
  for (const name of seen.ignored) if (!leftAlone.has(name)) leave(name, 'Git ignores it')

  const isFolder = (name) => {
    const found = seen.disk.find(name)
    return found?.path === name && found.entry.isDirectory()
  }
  const stays = [...seen.files.keys()].filter((name) => !vacated.has(name))
  const needed = new Set([...stays, ...write].flatMap(parents))
  const oldFolders = new Set([...emptyFolders, ...[...vacated].flatMap(parents)].filter((name) => !needed.has(name)))
  const digest = createHash('sha256')
    .update(JSON.stringify([frame.id, frame.tree, frame.modes, seen.tree, seen.modes, write, remove]))
    .digest('hex')
    .slice(0, 12)

  return {
    items,
    oldFolders: [...oldFolders].map((name) => ({ path: name, perm: lstat(path.join(root, name)).mode & 0o777 })),
    newFolders: [...needed].filter((name) => !isFolder(name)),
    plan: {
      digest,
      write,
      remove,
      leftAlone: [...leftAlone.values()].sort(byPath),
      refused,
      notes: [],
      dependencies: items.some((item) => MANIFESTS.has(item.path.split('/').at(-1))),
    },
  }
}
