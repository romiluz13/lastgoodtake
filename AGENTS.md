# Last Good Take

A command-line tool that photographs a web app at every prompt and lets people go back to an earlier frame.

- Node 22 or later, ES modules, no npm dependencies. Do not add one.
- Tests: `npm test` (node:test, real temporary folders, real git, real Chrome).
- Use the words in `GLOSSARY.md`, in code and on screen.
- Last Good Take never destroys a user's bytes, it moves them. Read `docs/adr/0001-move-never-destroy.md` before touching anything that writes to a project.
- Tests and manual runs must set `LASTGOODTAKE_HOME` to a temporary folder and must never run against a real project.
- Every launch of Chrome passes `--use-mock-keychain`. <!-- scar: 2026-12-27 - tests with a temporary HOME opened a keychain popup every few seconds and blocked the Mac -->

## Agent skills

### Issue tracker

Local Markdown under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. See `docs/agents/domain.md`.
