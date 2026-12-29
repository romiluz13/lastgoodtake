import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { activePrompts } from '../src/prompts.js';
import { at, claude, codex, writeLog } from './fixtures/logs.js';

let box; let root; let homes;
beforeEach(() => {
  box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-prompts-')));
  process.env.LASTGOODTAKE_HOME = path.join(box, 'store');
  root = path.join(box, 'site');
  fs.mkdirSync(path.join(root, 'web'), { recursive: true });
  homes = [path.join(box, '.claude'), path.join(box, '.codex')];
});
afterEach(() => fs.rmSync(box, { recursive: true, force: true }));

const claudeLog = (session) => path.join(box, '.claude', 'projects', '-any-name', `${session}.jsonl`);
const codexLog = (name) => path.join(box, '.codex', 'sessions', '2026', '10', '01', `rollout-${name}.jsonl`);
const ask = (minute = 5) => activePrompts(root, { before: at(minute), homes });
const texts = async (minute) => (await ask(minute)).map((prompt) => prompt.text);

test('the prompt a Claude Code session is working on', async () => {
  const record = claude.typed(root, 1, 'make the header blue');
  writeLog(claudeLog('aaa'), [record, claude.assistant(root, 2)]);
  assert.deepEqual(await ask(), [{ id: record.uuid, text: 'make the header blue', agent: 'claude', session: 'aaa', at: at(1) }]);
});

test('only what the person wrote counts as a prompt', async (t) => {
  for (const [kind, record] of Object.entries(claude.notHuman(root, 2))) {
    await t.test(kind, async () => {
      writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'the real one'), record, claude.assistant(root, 3)]);
      assert.deepEqual(await texts(), ['the real one']);
    });
  }
});

test('every shape a person’s prompt takes is read', async (t) => {
  const shapes = {
    'typed while the agent was working': [claude.queued(root, 2, 'also the footer'), 'also the footer'],
    'sent through the SDK': [claude.sdk(root, 2, 'from the SDK'), 'from the SDK'],
    'written by an older Claude Code': [claude.older(root, 2, 'no origin field'), 'no origin field'],
    'with a picture attached': [claude.blocks(root, 2, 'like this picture'), 'like this picture'],
    'a command with words after it': [claude.command(root, 2, 'frontend-design', 'make it warmer'), '/frontend-design make it warmer'],
    'pasted text': [claude.typed(root, 2, '<pasted_content id="1">use these colours</pasted_content id="1">'), 'use these colours'],
  };
  for (const [shape, [record, text]] of Object.entries(shapes)) {
    await t.test(shape, async () => {
      writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'earlier'), record, claude.assistant(root, 3)]);
      assert.deepEqual(await texts(), [text]);
    });
  }
});

test('a session counts when it works inside the project, wherever it started', async (t) => {
  await t.test('a subfolder', async () => {
    writeLog(claudeLog('aaa'), [claude.typed(path.join(root, 'web'), 1, 'in web')]);
    assert.deepEqual(await texts(), ['in web']);
  });
  await t.test('started outside, then moved in', async () => {
    writeLog(claudeLog('aaa'), [claude.typed(box, 1, 'build me a site'), claude.assistant(root, 2)]);
    assert.deepEqual(await texts(), ['build me a site']);
  });
  await t.test('another project, even one with the same start of name', async () => {
    writeLog(claudeLog('aaa'), [claude.typed(`${root}-other`, 1, 'not ours'), claude.assistant(`${root}-other`, 2)]);
    assert.deepEqual(await texts(), []);
  });
});

test('a session that went quiet long before the frame is not named', async () => {
  writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'old work'), claude.assistant(root, 2)]);
  assert.deepEqual(await texts(11), ['old work']);
  assert.deepEqual(await texts(13), []);
});

test('a prompt sent after the frame is not given to it', async () => {
  writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'first'), claude.assistant(root, 2), claude.typed(root, 8, 'second')]);
  assert.deepEqual(await texts(5), ['first']);
  assert.deepEqual(await texts(9), ['second']);
});

test('two sessions at once are both named, newest first', async () => {
  writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'claude work'), claude.assistant(root, 4)]);
  writeLog(codexLog('one'), [codex.meta(root), codex.turn(root, 2), codex.user(2, 'codex work'), codex.reply(3)]);
  assert.deepEqual((await ask()).map(({ agent, text }) => [agent, text]), [['codex', 'codex work'], ['claude', 'claude work']]);
});

test('a Codex prompt, not the context Codex puts in as the user', async () => {
  writeLog(codexLog('one'), [codex.meta(root), codex.turn(root, 1), codex.user(1, 'add a pricing page', 'item-7'),
    codex.injected(2, '<environment_context>x</environment_context>'), codex.injected(2, '# AGENTS.md instructions'),
    codex.user(3, '<hc>\nfrom: lead\n</hc>', 'item-8'), codex.reply(4)]);
  assert.deepEqual(await ask(), [{ id: 'item-7', text: 'add a pricing page', agent: 'codex', session: 'c1', at: at(1) }]);
});

test('an older Codex prompt record is read too', async () => {
  writeLog(codexLog('one'), [codex.meta(root), codex.oldUser(1, 'older codex'), codex.reply(2)]);
  assert.deepEqual(await texts(), ['older codex']);
});

test('a Codex subagent and a Codex session elsewhere are not named', async () => {
  writeLog(codexLog('sub'), [codex.meta(root, { thread_source: 'subagent', source: { subagent: {} } }), codex.user(1, 'delegated')]);
  writeLog(codexLog('far'), [codex.meta(box), codex.turn(box, 1), codex.user(1, 'elsewhere')]);
  assert.deepEqual(await texts(), []);
});

test('a half-written last line is ignored', async () => {
  writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'whole')]);
  fs.appendFileSync(claudeLog('aaa'), '{"type":"user","timestamp":"');
  fs.utimesSync(claudeLog('aaa'), new Date(at(2)), new Date(at(2)));
  assert.deepEqual(await texts(), ['whole']);
});

test('nothing is written to any log, and a missing home is not an error', async () => {
  writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'x')]);
  const before = fs.statSync(claudeLog('aaa'), { bigint: true });
  await ask();
  const after = fs.statSync(claudeLog('aaa'), { bigint: true });
  assert.deepEqual([after.mtimeNs, after.ctimeNs, after.size], [before.mtimeNs, before.ctimeNs, before.size]);
  assert.deepEqual(await activePrompts(root, { before: at(5), homes: [path.join(box, 'nowhere')] }), []);
});

function hugeLog(file, records) {
  writeLog(file, []);
  fs.truncateSync(file, 700 * 1024 * 1024);
  fs.appendFileSync(file, `\n${records.map((record) => `${JSON.stringify(record)}\n`).join('')}`);
  fs.utimesSync(file, new Date(at(3)), new Date(at(3)));
}

test('a 700 MB log is read in under a second', async (t) => {
  const output = () => claude.assistant(root, 2, 'x'.repeat(100_000));
  await t.test('with the prompt a long way from the end', async () => {
    hugeLog(claudeLog('aaa'), [claude.typed(root, 1, 'deep down'), ...Array.from({ length: 100 }, output)]);
    const started = performance.now();
    assert.deepEqual(await texts(), ['deep down']);
    assert.ok(performance.now() - started < 1000);
  });
  await t.test('with no prompt near the end at all', async () => {
    hugeLog(claudeLog('aaa'), [output()]);
    const started = performance.now();
    assert.deepEqual(await texts(), []);
    assert.ok(performance.now() - started < 1000);
  });
});

test('a newest prompt that cannot be read for certain gives no label, never an older prompt', async (t) => {
  const unclear = {
    'it begins with a tag of the person’s own': claude.typed(root, 2, '<h1> is too big, make it smaller'),
    'it is only a picture': claude.blocks(root, 2, ''),
  };
  for (const [kind, record] of Object.entries(unclear)) {
    await t.test(kind, async () => {
      writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'earlier'), record, claude.assistant(root, 3)]);
      assert.deepEqual(await texts(), []);
    });
  }
});

test('a command of the person’s own is the prompt, a built-in one is not', async () => {
  writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'earlier'), claude.command(root, 2, 'redesign', ''), claude.command(root, 3, 'model', '')]);
  assert.deepEqual(await texts(), ['/redesign']);
});

test('a session reached through two names is named once', async () => {
  writeLog(claudeLog('aaa'), [claude.typed(root, 1, 'once')]);
  fs.symlinkSync(path.join(box, '.claude'), path.join(box, '.claude-personal'));
  homes.push(path.join(box, '.claude-personal'));
  assert.deepEqual(await texts(), ['once']);
});
