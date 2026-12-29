import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// How long after its last record a session still counts as working.
const ACTIVE = 10 * 60 * 1000;
const CHUNK = 256 * 1024;
// How far back a log is read. If the prompt lies further back than this, the frame gets a time label.
const REACH = 32 * 1024 * 1024;

function defaultHomes() {
  const found = [process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME].filter(Boolean);
  for (const name of list(os.homedir())) {
    if (/^\.(claude|codex)/.test(name.name)) found.push(path.join(os.homedir(), name.name));
  }
  return [...new Set(found.map((home) => path.resolve(home)))];
}

function list(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

const jsonl = (dir) => list(dir).filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => path.join(dir, entry.name));
const folders = (dir) => list(dir).filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));

function parse(line) {
  try { return JSON.parse(line); } catch { return null; }
}

// The records of a log, newest first, without reading the rest of the file.
function* newestFirst(fd, size) {
  let tail = [];
  for (let end = size; end > 0 && size - end < REACH;) {
    const start = Math.max(0, end - CHUNK);
    const chunk = Buffer.alloc(end - start);
    fs.readSync(fd, chunk, 0, chunk.length, start);
    let stop = chunk.length;
    for (let i = chunk.lastIndexOf(10); i >= 0; i = i > 0 ? chunk.lastIndexOf(10, i - 1) : -1) {
      const line = Buffer.concat([chunk.subarray(i + 1, stop), ...tail]);
      tail = [];
      stop = i;
      if (line.length) { const record = parse(line.toString()); if (record) yield record; }
    }
    tail.unshift(chunk.subarray(0, stop));
    end = start;
    if (end === 0) { const record = parse(Buffer.concat(tail).toString()); if (record) yield record; }
  }
}

function firstRecord(fd) {
  const head = Buffer.alloc(1024 * 1024);
  const text = head.toString('utf8', 0, fs.readSync(fd, head, 0, head.length, 0));
  return parse(text.slice(0, text.indexOf('\n')));
}

// Tags that programs wrap around their own messages in a session.
const MACHINE_TAGS = new Set(['task-notification', 'system-reminder', 'local-command-stdout', 'local-command-stderr',
  'local-command-caveat', 'bash-input', 'bash-stdout', 'bash-stderr', 'hc', 'teammate-message', 'agent-message',
  'cross-session-message', 'artifact-content-authored-by-others', 'environment_context', 'user_instructions', 'turn_aborted']);
// Commands of the agent's own that ask it for no work.
const BUILT_IN = new Set(['clear', 'compact', 'model', 'config', 'resume', 'login', 'logout', 'status', 'cost', 'usage',
  'help', 'exit', 'mcp', 'permissions', 'agents', 'memory', 'doctor', 'context', 'export', 'rename', 'fast', 'effort',
  'theme', 'vim', 'plugin', 'hooks', 'ide']);
// A person asked for something here, but not in a shape we can quote with certainty.
const UNREADABLE = Symbol('unreadable');

// The words a person wrote; null for a program's message, which the search passes over.
function written(text) {
  const command = text.match(/^\s*(?:<command-message>[^<]*<\/command-message>\s*)?<command-name>\/?([^<]+)<\/command-name>/);
  if (command) {
    const args = text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1].trim();
    if (args) return `/${command[1]} ${args}`;
    return BUILT_IN.has(command[1]) ? null : `/${command[1]}`;
  }
  const trimmed = text.trim();
  if (trimmed.startsWith('[Request interrupted') || trimmed.startsWith('Caveat:')) return null;
  if (trimmed.startsWith('<pasted_content')) return trimmed.replace(/<\/?pasted_content[^>]*>/g, '').trim() || UNREADABLE;
  const tag = trimmed.match(/^<([a-z][\w-]*)[\s>]/i)?.[1];
  if (tag) return MACHINE_TAGS.has(tag) ? null : UNREADABLE;
  return trimmed.replace(/<\/?pasted_content[^>]*>/g, '') || UNREADABLE;
}

const textOf = (content) => (typeof content === 'string' ? content
  : (content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n'));

function claudeRecord(record) {
  const cwd = record.cwd;
  const queued = record.attachment?.type === 'queued_command' ? record.attachment : null;
  if (queued) {
    const human = queued.commandMode === 'prompt' && !queued.isMeta && (queued.origin?.kind ?? 'human') === 'human';
    return { cwd, id: record.uuid, text: human ? written(textOf(queued.prompt)) : null };
  }
  const human = record.type === 'user'
    && !record.isMeta && !record.isSidechain && !record.isCompactSummary && !record.isVisibleInTranscriptOnly
    && !record.toolUseResult && !record.sourceToolAssistantUUID && !record.sourceToolUseID
    && (record.origin?.kind ?? 'human') === 'human' && record.promptSource !== 'system'
    && !(Array.isArray(record.message?.content) && record.message.content.some((block) => block.type === 'tool_result'));
  return { cwd, id: record.uuid, text: human ? written(textOf(record.message.content)) : null };
}

function codexRecord({ type, payload = {} }) {
  const cwd = type === 'turn_context' ? payload.cwd : payload.item?.cwd;
  if (type !== 'event_msg') return { cwd };
  if (payload.type === 'user_message') return { cwd, id: payload.client_id ?? payload.turn_id, text: written(payload.message ?? '') };
  if (payload.type === 'item_completed' && payload.item?.type === 'UserMessage') {
    return { cwd, id: payload.item.id, text: written((payload.item.content ?? []).map((block) => block.text ?? '').join('\n')) };
  }
  return { cwd };
}

function insideProject(root) {
  const known = new Map();
  return (cwd) => {
    if (!cwd) return false;
    if (!known.has(cwd)) {
      let real = cwd;
      try { real = fs.realpathSync(cwd); } catch { /* a folder that is gone keeps its written name */ }
      known.set(cwd, real === root || real.startsWith(root + path.sep));
    }
    return known.get(cwd);
  };
}

// The newest thing the person asked this session for, if it was working on the project at that moment.
function lastPrompt(records, read, before, inside, startedInside) {
  let working = false;
  let here = false;
  for (const record of records) {
    const time = Date.parse(record.timestamp);
    if (!(time <= before)) continue;
    if (!working && before - time > ACTIVE) return null;
    working = true;
    const { cwd, id, text } = read(record);
    here ||= inside(cwd);
    if (text === UNREADABLE) return null;
    if (text) return here || startedInside ? { id: id ?? `${time}`, text, at: new Date(time).toISOString() } : null;
  }
  return null;
}

export function activePrompts(root, { before = Date.now(), homes = defaultHomes() } = {}) {
  const until = new Date(before).getTime();
  const inside = insideProject(fs.realpathSync(root));
  const logs = homes.flatMap((home) => [
    ...folders(path.join(home, 'projects')).flatMap(jsonl).map((file) => ({ file, agent: 'claude' })),
    ...folders(path.join(home, 'sessions')).flatMap(folders).flatMap(folders).flatMap(jsonl).map((file) => ({ file, agent: 'codex' })),
  ]);
  const seen = new Set();
  const found = [];
  for (const { file, agent } of logs) {
    let fd;
    try {
      const { mtimeMs, size } = fs.statSync(file);
      if (mtimeMs < until - ACTIVE) continue;
      // Two agent homes can be links to the same folder.
      const real = fs.realpathSync(file);
      if (seen.has(real)) continue;
      seen.add(real);
      fd = fs.openSync(file, 'r');
      let session = path.basename(file, '.jsonl');
      let startedInside = false;
      if (agent === 'codex') {
        const meta = firstRecord(fd)?.payload;
        if (!meta || meta.thread_source === 'subagent' || meta.source?.subagent) continue;
        session = meta.id;
        startedInside = inside(meta.cwd);
      }
      const prompt = lastPrompt(newestFirst(fd, size), agent === 'codex' ? codexRecord : claudeRecord, until, inside, startedInside);
      if (prompt) found.push({ ...prompt, agent, session });
    } catch (error) {
      // A log that was moved or locked while we looked costs a label, not the frame.
      if (!error.code) throw error;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return found.sort((a, b) => b.at.localeCompare(a.at));
}
