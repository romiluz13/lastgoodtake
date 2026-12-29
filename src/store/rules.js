import fs from 'node:fs'
import path from 'node:path'
import { lstat, plain } from './files.js'
import { projectGit, splitNul } from './git.js'
import { gitFailed } from './list.js'
import { parents } from './moves.js'

const LOOKED_AT = 200
const NAMED = 10
const isRules = (name) => path.posix.basename(name) === '.gitignore'

/**
 * Says which files that frames never hold Git ignores now and would see again after going back.
 * Git answers it from two copies of the ignore rules in the store: as they are, and as they would be.
 */
export async function visibleAgain(root, { dir, repo, items, seen }) {
  const changing = items.filter((item) => isRules(item.path))
  if (!changing.length) return []
  const hasGit = (folder) => seen.disk.listing(folder) instanceof Map && seen.disk.listing(folder).has('.git')

  // Git tells folders apart from what is in them (`logs/*`), so a folder is judged by its first files.
  function within(name) {
    if (!name.endsWith('/')) return [name]
    const found = []
    const walk = (folder) => {
      const entries = seen.disk.listing(folder)
      for (const [inner, entry] of entries instanceof Map ? entries : []) {
        if (found.length >= LOOKED_AT) return
        if (inner === '.git') continue
        if (entry.isDirectory()) walk(`${folder}/${inner}`)
        else found.push(`${folder}/${inner}`)
      }
    }
    walk(name.slice(0, -1))
    return found
  }

  const names = [...seen.ignored, ...seen.skipped.filter((entry) => !entry.tracked).map((entry) => entry.path)]
  const candidates = new Map()
  for (const name of new Set(names)) {
    if (!['', ...parents(name)].some(hasGit)) continue
    for (const file of within(name)) candidates.set(file, name)
  }
  if (!candidates.size) return []

  const rules = path.join(dir, 'rules')
  const gitDir = lstat(path.join(root, '.git')) ? await ownGitDir(root) : repo.dir
  async function ignored() {
    const args = [`--git-dir=${gitDir}`, `--work-tree=${rules}`, 'check-ignore', '--no-index', '--stdin', '-z']
    const { code, stdout, stderr } = await projectGit(rules, args, [...candidates.keys()].map((name) => name + '\0').join(''))
    if (code > 1) throw gitFailed(root, stderr)
    return new Set(splitNul(stdout))
  }
  function put(name, bytes) {
    fs.mkdirSync(path.dirname(path.join(rules, name)), { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(rules, name), bytes, { mode: 0o600 })
  }

  fs.rmSync(rules, { recursive: true, force: true })
  fs.mkdirSync(rules, { mode: 0o700 })
  try {
    for (const [name, { type }] of seen.files) {
      // The agent may delete a file at any moment, and going back looks at everything again.
      if (isRules(name) && type === 'file' && lstat(path.join(root, name))) put(name, fs.readFileSync(path.join(root, name)))
    }
    const now = await ignored()
    for (const { path: name, goal } of changing) {
      fs.rmSync(path.join(rules, name), { force: true })
      if (goal?.type === 'file') await repo.read([goal.sha], (sha, bytes) => put(name, bytes))
    }
    const then = await ignored()
    return [...new Set([...now].filter((name) => !then.has(name)).map((name) => candidates.get(name)))].sort()
  } finally {
    fs.rmSync(rules, { recursive: true, force: true })
  }
}

async function ownGitDir(root) {
  const { code, stdout, stderr } = await projectGit(root, ['rev-parse', '--absolute-git-dir'])
  if (code !== 0) throw gitFailed(root, stderr)
  return stdout.toString().replace(/\n$/, '')
}

export function visibleNote(names) {
  const rest = names.length > NAMED ? ` and ${names.length - NAMED} more` : ''
  const [these, them] = names.length === 1 ? ['this', 'it'] : ['these', 'them']
  return (
    `Git will see ${these} again, because the ignore rules of this frame are older: ${plain(names.slice(0, NAMED).join(', '))}${rest}. ` +
    `Last Good Take keeps ${them} out of its frames. Add ${them} to .gitignore before you commit.`
  )
}
