// Goes back, finishes or puts back in a process of its own, and is killed at the step asked for:
// a number, or a name and path such as "placed a.js". WRITE_AT and WRITE name a step and a file:
// just then, somebody else replaces that file.
import fs from 'node:fs'
import path from 'node:path'
import { openStore } from '../src/store.js'

const [root, home, action, killAt] = process.argv.slice(2)
let count = 0
const onStep = (name, file) => {
  count += 1
  const step = `${name} ${file ?? ''}`.trim()
  console.log(step)
  if (step === process.env.WRITE_AT) {
    const target = path.join(root, process.env.WRITE)
    fs.writeFileSync(`${target}.tmp`, 'NEW WORK')
    fs.renameSync(`${target}.tmp`, target)
  }
  if (killAt === step || killAt === String(count)) {
    process.kill(process.pid, 'SIGKILL')
    // The signal lands within moments; nothing more may happen until it does.
    for (;;);
  }
}
const store = await openStore(root, { home, now: () => Date.now() + 60_000, onStep })
if (action === 'back') await store.goBack(1, (await store.plan(1)).digest)
else if (store.unfinished()) await store.resolve(action)
else console.log('nothing to do')
await store.close()
