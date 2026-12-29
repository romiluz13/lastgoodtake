// A dev server that serves the folder it is started in.
import { serveStatic } from '../../src/devserver.js'

const site = await serveStatic(process.cwd())
console.log(`  Local: ${site.url}`)
