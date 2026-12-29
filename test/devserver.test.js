import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runDev, findDevServer, serveStatic } from '../src/devserver.js';

const APP = path.resolve(import.meta.dirname, 'fixtures/app.mjs');
const WRAP = path.resolve(import.meta.dirname, 'fixtures/wrap.mjs');
let box; let root; let started;

beforeEach(() => {
  box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-dev-')));
  process.env.LASTGOODTAKE_HOME = path.join(box, 'store');
  root = path.join(box, 'project');
  fs.mkdirSync(path.join(root, 'web'), { recursive: true });
  started = [];
});
afterEach(async () => {
  for (const child of started) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    const gone = new Promise((done) => child.once('exit', done));
    child.kill('SIGKILL');
    await gone;
  }
  fs.rmSync(box, { recursive: true, force: true });
});

// The environment npm run gives the tests must not look like a dev script to the code under test.
let clean;
beforeEach(() => {
  clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('npm_') && name !== 'LASTGOODTAKE_ROOT'));
});
const run = async (argv, options = {}) => {
  const out = await runDev(argv, root, { env: clean, cwd: root, ...options });
  started.push(out.child);
  return out;
};
const body = async (url) => (await fetch(url)).text();

test('the address the dev server prints is the one that is photographed', async () => {
  const { url, child } = await run([process.execPath, APP]);
  assert.match(url, /^http:\/\/localhost:\d+\/$/);
  assert.ok(child.pid > 0);
  assert.equal(await body(url), '<h1>app</h1>');
});

test('a dev server that prints no address is found by what it listens on', async () => {
  const { url } = await run([process.execPath, APP, 'silent']);
  assert.equal(await body(url), '<h1>app</h1>');
});

const printed = {
  'an address followed by punctuation': ['punctuation', /^http:\/\/localhost:\d+\/$/, '<h1>app</h1>'],
  'an address with a base path': ['base', /^http:\/\/localhost:\d+\/app\/$/, '<h1>based</h1>'],
  'an API printed before the app': ['api-first', /^http:\/\/localhost:\d+\/$/, '<h1>app</h1>'],
  'a dead address printed before the app': ['dead-first', /^http:\/\/localhost:\d+\/$/, '<h1>app</h1>'],
};
for (const [kind, [mode, shape, content]] of Object.entries(printed)) {
  test(`the app is found from ${kind}`, async () => {
    const { url } = await run([process.execPath, APP, mode]);
    assert.match(url, shape);
    assert.equal(await body(url), content);
  });
}

test('an https address is given back and nothing fails', async () => {
  const { url } = await run([process.execPath, APP, 'https']);
  assert.match(url, /^https:\/\/localhost:\d+\/$/);
});

test('two silent pages from one command: no guess, and no long wait', async () => {
  const started = Date.now();
  const { url } = await run([process.execPath, APP, 'two']);
  assert.equal(url, null);
  assert.ok(Date.now() - started < 10000);
});

test('a command that ends keeps its exit code and has no address', async () => {
  const { url, done } = await run([process.execPath, APP, 'quits']);
  assert.equal(url, null);
  assert.equal(await done, 7);
});

test('a command that does not exist is said plainly', async () => {
  await assert.rejects(run(['no-such-command-here']), { code: 'NO_COMMAND', message: 'Could not run "no-such-command-here": there is no such command.' });
});

function wrapper(argv, { env = {}, cwd = root } = {}) {
  const child = spawn(process.execPath, [WRAP, ...argv], { cwd, env: { ...clean, WRAP_ROOT: root, ...env } });
  started.push(child);
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { out += chunk; });
  const ended = new Promise((done) => child.once('close', (code) => done({ code, out })));
  const says = (pattern) => new Promise((done, fail) => {
    const timer = setInterval(() => { if (pattern.test(out)) { clearInterval(timer); done(); } }, 20);
    ended.then(() => { clearInterval(timer); if (pattern.test(out)) done(); else fail(new Error(out)); });
  });
  return { child, ended, says };
}

test('Ctrl+C reaches the dev server, and its exit code is kept', async () => {
  const { child, ended, says } = wrapper([process.execPath, APP]);
  await says(/READY http/);
  child.kill('SIGINT');
  const { code, out } = await ended;
  assert.match(out, /closing/);
  assert.equal(code, 42);
});

test('a dev server ended by a signal is reported the way a shell reports it', async () => {
  const { child, ended, says } = wrapper([process.execPath, APP]);
  await says(/READY http/);
  child.kill('SIGTERM');
  assert.equal((await ended).code, 143);
});

test('Last Good Take does not start the script it was started from', async () => {
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'p', scripts: { dev: `"${process.execPath}" "${WRAP}" npm run dev` } }));
  const child = spawn('npm', ['run', 'dev'], { cwd: root, env: { ...clean, WRAP_ROOT: root, npm_config_cache: path.join(box, 'npm') } });
  started.push(child);
  let out = '';
  child.stderr.on('data', (chunk) => { out += chunk; });
  const code = await new Promise((done) => child.once('close', done));
  assert.equal(code, 64);
  assert.equal(out.match(/SELF_START/g).length, 1);
  assert.match(out, /"dev": "lastgoodtake next dev"/);
});

test('another script, or another package’s script of the same name, is started', async () => {
  const fromDev = { ...clean, npm_lifecycle_event: 'dev', npm_package_json: path.join(root, 'package.json') };
  for (const [dir, scripts] of [[root, { dev: 'x', 'dev:web': 'x' }], [path.join(root, 'web'), { dev: `"${process.execPath}" "${APP}" quits` }]]) {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', scripts }));
  }
  const inner = await run(['npm', 'run', 'dev'], { env: fromDev, cwd: path.join(root, 'web') });
  assert.equal(await inner.done, 7);
  for (const argv of [['npm', 'run', 'dev'], ['npm', 'run-script', 'dev'], ['yarn', 'dev'], ['pnpm', 'run', 'dev'], ['bun', 'run', 'dev']]) {
    await assert.rejects(run(argv, { env: fromDev }), { code: 'SELF_START' }, argv.join(' '));
  }
});

test('Last Good Take inside Last Good Take for the same project is refused', async () => {
  const outer = wrapper([process.execPath, WRAP, process.execPath, APP]);
  const { code, out } = await outer.ended;
  assert.equal(code, 64);
  assert.match(out, /SELF_START: Last Good Take is already running for this project/);
  assert.match(out, /"dev": "lastgoodtake next dev"/);
});

function app(mode, cwd) {
  const child = spawn(process.execPath, [APP, mode], { cwd });
  started.push(child);
  return new Promise((done) => child.stdout.once('data', (chunk) => done(Number(String(chunk).replace(/\x1b\[\d+m/g, '').match(/(\d+)\/?\s*$/m)[1]))));
}

test('a running server is accepted only when it runs inside the project', async () => {
  const elsewhere = path.join(box, 'other');
  fs.mkdirSync(elsewhere);
  await app('vite', elsewhere);
  await app('api', root);
  assert.equal(await findDevServer(root), null);
  const port = await app('vite', path.join(root, 'web'));
  assert.equal(await findDevServer(root), `http://localhost:${port}/`);
  await app('vite', root);
  assert.equal(await findDevServer(root), null, 'two pages: ask which');
});

const get = (url, pathname, headers = {}) => new Promise((done, fail) => {
  const { hostname, port } = new URL(url);
  http.get({ hostname, port, path: pathname, headers }, (response) => {
    let text = '';
    response.on('data', (chunk) => { text += chunk; });
    response.on('end', () => done({ status: response.statusCode, type: response.headers['content-type'], cache: response.headers['cache-control'], text }));
  }).on('error', fail);
});

test('a folder with index.html is served to this computer only, without its secrets', async () => {
  fs.writeFileSync(path.join(root, 'index.html'), '<h1>static</h1>');
  fs.writeFileSync(path.join(root, 'web/index.html'), 'sub');
  fs.writeFileSync(path.join(root, 'style.css'), 'b{}');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(box, 'outside.txt'), 'SECRET=2');
  fs.symlinkSync(path.join(box, 'outside.txt'), path.join(root, 'leak.txt'));
  const site = await serveStatic(root);
  try {
    assert.match(site.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const home = await get(site.url, '/');
    assert.deepEqual([home.status, home.type, home.cache, home.text], [200, 'text/html; charset=utf-8', 'no-store', '<h1>static</h1>']);
    assert.equal((await get(site.url, '/style.css?v=2')).type, 'text/css; charset=utf-8');
    assert.equal((await get(site.url, '/web/')).text, 'sub');
    for (const bad of ['/missing', '/.env', '/%2eenv', '/..%2foutside.txt', '/%2e%2e/outside.txt', '/leak.txt', '/%E0%A4%A']) {
      const answer = await get(site.url, bad);
      assert.equal(answer.status, 404, bad);
      assert.doesNotMatch(answer.text, /SECRET/, bad);
    }
    assert.equal((await get(site.url, '/', { host: 'evil.example' })).status, 403);
  } finally { await site.close(); }
});

test('a running server that redirects, or is slow to answer, is still found', async (t) => {
  for (const mode of ['redirect', 'slow']) {
    await t.test(mode, async () => {
      const dir = path.join(root, mode);
      fs.mkdirSync(dir);
      const port = await app(mode, dir);
      assert.equal(await findDevServer(dir), `http://localhost:${port}/`);
    });
  }
});
