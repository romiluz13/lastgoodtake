// Does what the lastgoodtake command does with a dev server, and nothing else.
import { runDev } from '../../src/devserver.js';

try {
  const { url, done } = await runDev(process.argv.slice(2), process.env.WRAP_ROOT);
  process.stderr.write(`READY ${url}\n`);
  process.exitCode = await done;
} catch (error) {
  process.stderr.write(`${error.code}: ${error.message}\n`);
  process.exitCode = 64;
}
