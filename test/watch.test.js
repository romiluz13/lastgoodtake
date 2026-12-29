import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watch } from '../src/watch.js';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let root; let settled; let watcher;

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-watch-')));
  process.env.LASTGOODTAKE_HOME = path.join(root, '..', 'lastgoodtake-watch-home');
  for (const dir of ['src', 'node_modules/x', '.git', '.next', '.lastgoodtake-moving']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  // macOS reports changes a moment late; let the set-up above go by before watching.
  await sleep(300);
  settled = [];
});
afterEach(() => { watcher?.close(); fs.rmSync(root, { recursive: true, force: true }); });

const start = (options, onSettle = () => settled.push(Date.now())) => { watcher = watch(root, options, onSettle); return sleep(100); };
const write = (file, text = String(Math.random())) => fs.writeFileSync(path.join(root, file), text);

test('one call after a burst of changes goes quiet', async () => {
  await start({ quiet: 300, max: 5000 });
  const started = Date.now();
  for (let i = 0; i < 5; i += 1) { write(`src/f${i}.js`); await sleep(80); }
  await sleep(700);
  assert.equal(settled.length, 1);
  assert.ok(settled[0] - started >= 600, 'not before the quiet time after the last change');
});

test('changes that never stop are still reported', async () => {
  await start({ quiet: 300, max: 800 });
  for (let i = 0; i < 20; i += 1) { write('src/busy.js'); await sleep(100); }
  assert.ok(settled.length >= 2, `called ${settled.length} times`);
});

test('a delete and a new folder count as changes', async () => {
  write('src/old.js');
  await sleep(300);
  await start({ quiet: 200, max: 5000 });
  fs.rmSync(path.join(root, 'src/old.js'));
  await sleep(500);
  fs.mkdirSync(path.join(root, 'src/pages'));
  await sleep(500);
  assert.equal(settled.length, 2);
});

test('dependencies, caches, Git’s own folder and the moving folder are not changes', async () => {
  await start({ quiet: 200, max: 5000 });
  for (const file of ['node_modules/x/a.js', '.git/index', '.next/trace', '.lastgoodtake-moving/a', 'src/.DS_Store']) write(file);
  await sleep(600);
  assert.equal(settled.length, 0);
});

test('a change made while the last one is being handled is reported after it, not during', async () => {
  let running = 0; let most = 0;
  await start({ quiet: 150, max: 5000 }, async () => {
    running += 1; most = Math.max(most, running);
    await sleep(600);
    settled.push(Date.now());
    running -= 1;
  });
  write('src/a.js');
  await sleep(350);
  write('src/b.js');
  await sleep(1500);
  assert.equal(settled.length, 2);
  assert.equal(most, 1);
});

test('a handler that fails does not stop the watching', async () => {
  let calls = 0;
  await start({ quiet: 150, max: 5000 }, async () => { calls += 1; throw new Error('disk full'); });
  write('src/a.js');
  await sleep(500);
  write('src/b.js');
  await sleep(500);
  assert.equal(calls, 2);
});

test('nothing is reported after close', async () => {
  await start({ quiet: 200, max: 5000 });
  write('src/a.js');
  watcher.close();
  await sleep(500);
  assert.equal(settled.length, 0);
});
