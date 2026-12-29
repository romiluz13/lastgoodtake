import fs from 'node:fs'
import path from 'node:path'
import { projectGit } from './git.js'

const OPERATIONS = [
  ['MERGE_HEAD', 'merge'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
]

async function ask(root, args) {
  const { code, stdout } = await projectGit(root, args)
  return code === 0 ? stdout.toString().trim() : null
}

export async function readPosition(root) {
  if (!fs.existsSync(path.join(root, '.git'))) return { branch: null, head: null, operation: null }
  const [branch, head, gitDir] = await Promise.all([
    ask(root, ['symbolic-ref', '-q', '--short', 'HEAD']),
    ask(root, ['rev-parse', '-q', '--verify', 'HEAD']),
    ask(root, ['rev-parse', '--absolute-git-dir']),
  ])
  const running = OPERATIONS.find(([name]) => fs.existsSync(path.join(gitDir, name)))
  return { branch, head, operation: running ? running[1] : null }
}

const place = ({ branch, head }) => (branch ? `the branch ${branch}` : head ? `commit ${head.slice(0, 7)}` : 'no branch')

/** Whether the project's Git allows going back to this frame, and what to say about it. */
export async function comparePosition(root, frame) {
  const now = await readPosition(root)
  if (now.operation) {
    const message = `A ${now.operation} is in progress. Finish it or cancel it first, then go back.`
    return { refused: { code: 'operation', message }, notes: [] }
  }
  if (frame.head === now.head) return { refused: null, notes: [] }
  const isAncestor =
    frame.head === null ||
    (now.head !== null && (await ask(root, ['merge-base', '--is-ancestor', frame.head, now.head])) !== null)
  if (!isAncestor && (frame.branch === null || frame.branch !== now.branch)) {
    const message = `This frame was taken on ${place(frame)}, and you are on ${place(now)} now. Switch back first, then go back.`
    return { refused: { code: 'other-branch', message }, notes: [] }
  }
  if (!isAncestor) {
    return { refused: null, notes: ['The commits on this branch changed since this frame. They stay; the files will differ from them.'] }
  }
  const range = frame.head === null ? now.head : `${frame.head}..${now.head}`
  const count = Number(await ask(root, ['rev-list', '--count', range]))
  const times = count === 1 ? 'once' : `${count} times`
  const commits = count === 1 ? 'That commit stays' : 'Those commits stay'
  return { refused: null, notes: [`You committed ${times} since this frame. ${commits}; the files will differ from ${count === 1 ? 'it' : 'them'}.`] }
}
