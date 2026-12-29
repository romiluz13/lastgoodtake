import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { isLoopback } from './camera.js';

const PATIENCE = 120000;
// A first compile can keep a request waiting this long.
const SLOW = 10000;
// How long an address that serves no page waits for a better one to be printed.
const GRACE = 5000;
const LOCAL_ADDRESS = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?(?:\/[\w\-./~%]*)?/g;
const COLOURS = /\x1b\[[\d;]*m/g;
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const ELSEWHERE = /^(--prefix|--workspaces?|--filter|--dir|--cwd|-w|-C|-F)(=|$)/;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const failure = (code, message) => Object.assign(new Error(message), { name: 'LastGoodTakeError', code });

const within = (dir, root) => dir === root || dir.startsWith(root + path.sep);

function packageDir(from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    if (dir === path.dirname(dir)) return null;
  }
}

function runsOurOwnScript(argv, env, cwd) {
  const event = env.npm_lifecycle_event;
  if (!event || !RUNNERS.has(path.basename(argv[0]))) return false;
  const rest = argv.slice(1);
  if (rest.some((word) => ELSEWHERE.test(word))) return false;
  const words = rest.filter((word) => !word.startsWith('-'));
  if ((['run', 'run-script'].includes(words[0]) ? words[1] : words[0]) !== event) return false;
  if (!env.npm_package_json) return true;
  const target = packageDir(fs.realpathSync(cwd));
  return target === fs.realpathSync(path.dirname(env.npm_package_json));
}

const ask = (command, args) => new Promise((done) => {
  execFile(command, args, { timeout: 5000 }, (error, stdout) => done(stdout ?? ''));
});

async function listening() {
  const found = [];
  let pid = 0;
  for (const line of (await ask('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'])).split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    const at = line.match(/^n(\*|127\.0\.0\.1|\[::1?\]):(\d+)$/);
    if (at && pid !== process.pid) found.push({ pid, port: Number(at[2]) });
  }
  return found;
}

async function descendants(of) {
  const parents = new Map((await ask('ps', ['-axo', 'pid=,ppid='])).trim().split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number)));
  const mine = new Set([of]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, parent] of parents) if (mine.has(parent) && !mine.has(pid)) { mine.add(pid); grew = true; }
  }
  return mine;
}

// Only ever asked of this computer, where a dev server's own certificate is expected.
function get(url) {
  return new Promise((done) => {
    const client = url.startsWith('https:') ? https : http;
    const request = client.get(url, { timeout: SLOW, rejectUnauthorized: false }, (response) => {
      response.destroy();
      done({ status: response.statusCode, type: response.headers['content-type'] ?? '', location: response.headers.location });
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => done(null));
  });
}

// 'page' when the address leads to a web page, 'other' when something else answers, null when nothing does.
async function serves(url) {
  for (let hop = 0; hop < 5; hop += 1) {
    const answer = await get(url);
    if (!answer) return hop ? 'other' : null;
    if (answer.status < 300 || answer.status >= 400 || !answer.location) return answer.type.includes('text/html') ? 'page' : 'other';
    url = new URL(answer.location, url).href;
    if (!isLoopback(url)) return 'other';
  }
  return 'other';
}

async function webPages(sockets) {
  const urls = [...new Set(sockets.map(({ port }) => `http://localhost:${port}/`))];
  const kinds = await Promise.all(urls.map(serves));
  return urls.filter((url, i) => kinds[i] === 'page');
}

export async function findDevServer(root) {
  const real = fs.realpathSync(root);
  const sockets = await listening();
  if (!sockets.length) return null;
  const inside = new Set();
  let pid = 0;
  for (const line of (await ask('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', [...new Set(sockets.map((one) => one.pid))].join(',')])).split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && within(line.slice(1), real)) inside.add(pid);
  }
  const found = await webPages(sockets.filter((one) => inside.has(one.pid)));
  return found.length === 1 ? found[0] : null;
}

// Ctrl+C in a terminal already reaches the child; sending it again at once can make a tool quit without tidying up.
function forwardSignals(child) {
  const running = () => child.exitCode === null && child.signalCode === null;
  const forward = (signal) => {
    if (signal === 'SIGINT' && process.stdin.isTTY) setTimeout(() => { if (running()) child.kill(signal); }, 1000).unref();
    else child.kill(signal);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, forward);
  return () => { for (const signal of signals) process.off(signal, forward); };
}

export async function runDev(argv, root, { cwd = process.cwd(), env = process.env } = {}) {
  const real = fs.realpathSync(root);
  if (env.LASTGOODTAKE_ROOT === real) {
    throw failure('SELF_START', 'Last Good Take is already running for this project, so this would start it again. In package.json put your server\'s own command after lastgoodtake, for example "dev": "lastgoodtake next dev".');
  }
  if (runsOurOwnScript(argv, env, cwd)) {
    const script = env.npm_lifecycle_event;
    throw failure('SELF_START', `"${argv.join(' ')}" is the script that started Last Good Take, so it would start itself forever. In package.json put your server's own command after lastgoodtake, for example "${script}": "lastgoodtake next dev".`);
  }

  const child = spawn(argv[0], argv.slice(1), {
    cwd,
    env: { ...env, LASTGOODTAKE_ROOT: real, ...(process.stdout.isTTY && { FORCE_COLOR: env.FORCE_COLOR ?? '1' }) },
    stdio: ['inherit', 'pipe', 'pipe'],
  });
  await new Promise((done, fail) => {
    child.once('spawn', done);
    child.once('error', (error) => fail(failure('NO_COMMAND',
      `Could not run "${argv[0]}": ${error.code === 'ENOENT' ? 'there is no such command' : error.message}.`)));
  });

  const release = forwardSignals(child);
  const closed = new Promise((done) => child.once('close', done));
  let ended = false;
  const done = new Promise((resolve) => child.once('exit', async (code, signal) => {
    ended = true;
    // A grandchild can keep the pipes open long after the command itself has gone.
    await Promise.race([closed, sleep(500)]);
    release();
    resolve(code ?? 128 + os.constants.signals[signal]);
  }));

  const printed = new Set();
  let url = null;
  let looking = true;
  for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
    let line = '';
    from.on('data', (chunk) => {
      to.write(chunk);
      if (!looking) return;
      const lines = (line + chunk).split('\n');
      line = lines.pop().slice(-2000);
      for (const one of lines) {
        for (const [address] of one.replace(COLOURS, '').matchAll(LOCAL_ADDRESS)) {
          const local = address.replace(/\.+$/, '').replace(/0\.0\.0\.0|\[::\]/, 'localhost');
          if (isLoopback(local)) printed.add(new URL(local).href);
        }
      }
    });
  }

  const deadline = Date.now() + PATIENCE;
  let otherSince = null;
  for (let turn = 0; !url && !ended && Date.now() < deadline; turn += 1) {
    await sleep(100);
    const addresses = [...printed];
    const kinds = await Promise.all(addresses.map(serves));
    url = addresses.find((address, i) => kinds[i] === 'page') ?? null;
    if (url) break;
    if (kinds.includes('other')) {
      otherSince ??= Date.now();
      if (Date.now() - otherSince > GRACE) url = addresses[kinds.indexOf('other')];
    } else if (turn % 10 === 9) {
      const mine = await descendants(child.pid);
      const found = await webPages((await listening()).filter((one) => mine.has(one.pid)));
      // Two pages and nothing printed to choose by: the person is asked.
      if (found.length > 1) break;
      url = found[0] ?? null;
    }
  }
  looking = false;
  return { url, child, done };
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};

// The file a request asks for, or null. Nothing hidden and nothing outside the folder is served.
function fileFor(root, pathname) {
  const hidden = (parts) => parts.some((part) => part.startsWith('.'));
  try {
    const parts = decodeURIComponent(pathname).split(/[\\/]/).filter(Boolean);
    if (hidden(parts)) return null;
    let file = fs.realpathSync(path.join(root, ...parts));
    if (fs.statSync(file).isDirectory()) file = fs.realpathSync(path.join(file, 'index.html'));
    return within(file, root) && !hidden(path.relative(root, file).split(path.sep)) && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

export async function serveStatic(root) {
  const real = fs.realpathSync(root);
  const server = http.createServer((request, response) => {
    // A web site that points its own name at 127.0.0.1 must not be able to read the folder.
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(request.headers.host ?? '')) { response.writeHead(403).end(); return; }
    const [pathname, ...query] = request.url.split('?');
    const file = fileFor(real, pathname);
    if (!file) { response.writeHead(404, { 'content-type': TYPES['.txt'] }).end('Not found'); return; }
    if (!pathname.endsWith('/') && path.basename(file) === 'index.html' && !pathname.endsWith('index.html')) {
      response.writeHead(301, { location: [`${pathname.replace(/^[\/\\]+/, '/')}/`, ...query].join('?') }).end();
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
  });
  await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}
