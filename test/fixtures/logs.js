// Made-up log records in the shapes Claude Code and Codex write. No real log text.
import fs from 'node:fs';
import path from 'node:path';

export const at = (minutes) => new Date(Date.UTC(2026, 9, 1, 12, 0) + minutes * 60000).toISOString();

let uuid = 0;
const base = (cwd, minute, extra) => ({
  parentUuid: null, isSidechain: false, userType: 'external', entrypoint: 'cli',
  uuid: `u${++uuid}`, timestamp: at(minute), sessionId: 's', cwd, ...extra,
});
const user = (cwd, minute, content, extra = {}) => base(cwd, minute, { type: 'user', message: { role: 'user', content }, ...extra });

export const claude = {
  typed: (cwd, minute, text) => user(cwd, minute, text, { origin: { kind: 'human' }, promptSource: 'typed' }),
  sdk: (cwd, minute, text) => user(cwd, minute, text, { entrypoint: 'sdk-cli', promptSource: 'sdk' }),
  older: (cwd, minute, text) => user(cwd, minute, text),
  blocks: (cwd, minute, text) => user(cwd, minute, [{ type: 'image', source: {} }, { type: 'text', text }], { origin: { kind: 'human' }, promptSource: 'typed' }),
  queued: (cwd, minute, text, origin = { kind: 'human' }, extra = {}) => base(cwd, minute, { type: 'attachment', attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', origin, ...extra } }),
  assistant: (cwd, minute, text = 'ok') => base(cwd, minute, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }),
  command: (cwd, minute, name, args) => user(cwd, minute, `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n<command-args>${args}</command-args>`),
  notHuman: (cwd, minute) => ({
    'a tool result': user(cwd, minute, [{ type: 'tool_result', tool_use_id: 't', content: 'done' }], { toolUseResult: {}, sourceToolAssistantUUID: 'a' }),
    'a task notification': user(cwd, minute, '<task-notification>\n<status>completed</status>', { origin: { kind: 'task-notification' }, promptSource: 'system' }),
    'a queued task notification': base(cwd, minute, { type: 'attachment', attachment: { type: 'queued_command', prompt: '<task-notification>x', commandMode: 'task-notification', origin: { kind: 'task-notification' } } }),
    'a compaction summary': user(cwd, minute, 'This session is being continued from a previous conversation.', { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
    'command output': user(cwd, minute, '<local-command-stdout>Set model</local-command-stdout>'),
    'a command caveat': user(cwd, minute, '<local-command-caveat>Caveat: the messages below', { isMeta: true }),
    'shell input': user(cwd, minute, '<bash-input>ls</bash-input>'),
    'shell output': user(cwd, minute, '<bash-stdout>a.txt</bash-stdout>'),
    'a message from another agent session': user(cwd, minute, 'Another Claude session sent a message:\nhello', { isMeta: true, origin: { kind: 'peer' }, promptSource: 'system' }),
    'a queued message from another agent': base(cwd, minute, { type: 'attachment', attachment: { type: 'queued_command', prompt: 'do this', commandMode: 'prompt', origin: { kind: 'peer' }, isMeta: true } }),
    'a message another agent typed into the terminal': user(cwd, minute, '<hc>\nfrom: lead\ndo this\n</hc>', { origin: { kind: 'human' }, promptSource: 'typed' }),
    'injected instructions': user(cwd, minute, 'Read the skill first.', { isMeta: true }),
    'a system reminder': user(cwd, minute, '<system-reminder>remember</system-reminder>', { isMeta: true }),
    'a subagent prompt': user(cwd, minute, 'Search the code', { isSidechain: true }),
    'an interrupt marker': user(cwd, minute, [{ type: 'text', text: '[Request interrupted by user]' }]),
    'a command with nothing after it': claude.command(cwd, minute, 'clear', ''),
    'bookkeeping without a time': { type: 'last-prompt', lastPrompt: 'something else', sessionId: 's' },
  }),
};

const rollout = (minute, type, payload) => ({ timestamp: at(minute), ordinal: 1, type, payload });

export const codex = {
  meta: (cwd, extra = {}) => rollout(-60, 'session_meta', { id: 'c1', timestamp: at(-60), cwd, originator: 'codex-tui', source: 'cli', thread_source: 'user', base_instructions: 'x'.repeat(30000), ...extra }),
  turn: (cwd, minute) => rollout(minute, 'turn_context', { turn_id: 't', cwd }),
  user: (minute, text, id = 'item-1') => rollout(minute, 'event_msg', { type: 'item_completed', turn_id: 't', item: { type: 'UserMessage', id, content: [{ type: 'text', text }] } }),
  oldUser: (minute, text) => rollout(minute, 'event_msg', { type: 'user_message', message: text, images: [] }),
  injected: (minute, text) => rollout(minute, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }),
  reply: (minute) => rollout(minute, 'response_item', { type: 'message', role: 'assistant', content: [] }),
};

export function writeLog(file, records, mtimeMinute) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, records.map((record) => `${JSON.stringify(record)}\n`).join(''));
  const last = records.findLast((record) => record.timestamp)?.timestamp;
  const when = new Date(mtimeMinute === undefined ? last : at(mtimeMinute));
  fs.utimesSync(file, when, when);
}
