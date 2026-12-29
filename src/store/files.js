import { randomBytes } from 'node:crypto'
import fs from 'node:fs'

// File names and prompts come from outside, and must not be able to steer the terminal.
export const STEERING = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g
export const plain = (text) => text.replace(STEERING, '?')

export const absent = (error) => error.code === 'ENOENT' || error.code === 'ENOTDIR'

export function lstat(file) {
  try {
    return fs.lstatSync(file)
  } catch (error) {
    if (absent(error)) return null
    throw error
  }
}

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

// The file is either the old one or the whole new one, also after a power cut.
export function writeJson(file, value) {
  const draft = `${file}.${randomBytes(4).toString('hex')}`
  const handle = fs.openSync(draft, 'wx', 0o600)
  fs.writeFileSync(handle, JSON.stringify(value))
  fs.fsyncSync(handle)
  fs.closeSync(handle)
  fs.renameSync(draft, file)
}
