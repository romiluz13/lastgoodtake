import fs from 'node:fs';

// Folders that are never saved, so a change in one is not a new frame.
const IGNORED = new Set(['node_modules', '.git', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache', '.venv', 'venv',
  '__pycache__', '.lastgoodtake-moving', '.DS_Store']);

export const isIgnored = (name) => name.split(/[\\/]/).some((part) => IGNORED.has(part));

const report = (error) => console.error(`Last Good Take: ${error.message}`);

export function watch(root, { quiet = 1200, max = 15000, onChange }, onSettle) {
  let quietTimer = null;
  let maxTimer = null;
  let busy = false;
  let waiting = false;
  let closed = false;

  async function settle() {
    clearTimeout(quietTimer);
    clearTimeout(maxTimer);
    quietTimer = maxTimer = null;
    if (busy) { waiting = true; return; }
    busy = true;
    try { await onSettle(); } catch (error) { report(error); }
    busy = false;
    if (waiting && !closed) { waiting = false; changed(); }
  }

  function changed() {
    if (closed) return;
    clearTimeout(quietTimer);
    quietTimer = setTimeout(settle, quiet);
    maxTimer ??= setTimeout(settle, max);
  }

  // The name is not always given; a nameless change still counts.
  const watcher = fs.watch(root, { recursive: true }, (event, name) => {
    if (name && isIgnored(name)) return;
    onChange?.(name);
    changed();
  });
  watcher.on('error', report);

  return {
    close() {
      closed = true;
      clearTimeout(quietTimer);
      clearTimeout(maxTimer);
      watcher.close();
    },
  };
}
