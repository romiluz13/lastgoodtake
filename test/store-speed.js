// Measures the store on 20,000 files of 12 KB: node test/store-speed.js [files]
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from '../src/store.js'

const count = Number(process.argv[2] ?? 20_000)
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-speed-')))
process.on('exit', () => fs.rmSync(temp, { recursive: true, force: true }))
const root = path.join(temp, 'project')
const file = (i) => path.join(root, `d${i % 400}`, `f${i}.js`)
const text = () => randomBytes(6000).toString('hex')

fs.mkdirSync(root)
execFileSync('git', ['init', '-q', root])
for (let i = 0; i < Math.min(400, count); i += 1) fs.mkdirSync(path.dirname(file(i)))
for (let i = 0; i < count; i += 1) fs.writeFileSync(file(i), text())
// Hashes are reused only for files that have been quiet for 2 seconds.
await new Promise((resolve) => setTimeout(resolve, 2500))

const store = await openStore(root, { home: path.join(temp, 'home'), now: () => Date.now() + 60_000 })
async function measure(name, task) {
  const cpu = process.cpuUsage()
  const start = performance.now()
  const result = await task()
  const { user, system } = process.cpuUsage(cpu)
  const seconds = ((performance.now() - start) / 1000).toFixed(2)
  console.log(`${name.padEnd(34)} ${seconds.padStart(7)} s   (this process used ${((user + system) / 1e6).toFixed(2)} s of processor time)`)
  return result
}

console.log(`${count} files of 12 KB, ${os.cpus().length} cores, load ${os.loadavg()[0].toFixed(0)}, Node ${process.version}`)
await measure('first frame', () => store.save({}))
await measure('frame with nothing changed', () => store.save({}))
await measure('looking at the files (treeNow)', () => store.treeNow())
for (let i = 0; i < Math.min(10, count); i += 1) fs.writeFileSync(file(i), text())
await measure('frame with 10 files changed', () => store.save({}))
const plan = await measure('plan', () => store.plan(1))
await measure('going back over 10 files', () => store.goBack(1, plan.digest))
console.log(`store size ${(store.size() / 1e6).toFixed(0)} MB`)
await store.close()
