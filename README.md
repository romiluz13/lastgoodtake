# Last Good Take

It looked better three prompts ago. Last Good Take photographs your web app at every prompt you give your coding agent, so you can go back to the version you liked.

<p><picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/romiluz13/lastgoodtake/main/media/hero-still.webp">
  <img src="https://raw.githubusercontent.com/romiluz13/lastgoodtake/main/media/hero.webp" width="840" alt="A film strip of one web page. “A page for our lamp” is calm and green. “Make it pop”, “More modern” and “Bigger logo” each make it worse. “It looked better three prompts ago.” The strip runs back to the first page, and a red pencil circles it.">
</picture></p>

Try it in about a minute:

```sh
npx lastgoodtake demo
```

The demo is scripted: no agent runs. The film above shows it, and Last Good Take made that film. A script makes a lamp page worse in a temporary folder, you go back to the good one, and Ctrl+C deletes the folder.

**Before you start.** Last Good Take works with web pages only, and not with pages behind a sign-in. It needs Google Chrome or Chromium, Git, and Node 22 or later. It remembers from the moment you start it, so start it before you need it. It does not restore databases. It has been tested on a Mac only, with small Next.js 16 and Vite 8 apps among others, and on Windows it finds no Chrome, so it takes no pictures there.

## Use it on your own project

Install it once, which gives you the `lastgoodtake` command in every terminal:

```sh
npm install -g lastgoodtake
```

Then, in your project's folder, put it in front of the command that starts your dev server:

```sh
lastgoodtake npm run dev
```

Without installing it, write `npx lastgoodtake` in place of `lastgoodtake` in every command here, as in `npx lastgoodtake npm run dev`, and in the ones it prints for you.

The contact sheet opens in your browser. Prompt your agent as usual, and each prompt that changes your files adds a card: the page as it looked, with your words under it.

<p><img src="https://raw.githubusercontent.com/romiluz13/lastgoodtake/main/media/contact-sheet.webp" width="640" alt="The contact sheet of the demo: four pictures of the lamp page on black film, newest first. Under each one are the prompt and how long ago it was, from “Bigger logo.”, now, to “A page for our lamp.”, 3 prompts ago."></p>

The words come from the logs that Claude Code and Codex keep on your computer. With any other agent the cards show the time instead, and changes less than a minute apart share a card. While an agent changes files every two or three seconds, its files are saved, but the picture waits until it pauses. If your app also writes to its own files all the time, and your agent is not one of those two and changes the same file again and again, a version can be missed.

## Go back

Open a card to see it beside the page as it is now, with the files that will change.

<p><img src="https://raw.githubusercontent.com/romiluz13/lastgoodtake/main/media/compare.webp" width="840" alt="The first card of the demo beside the page now. Under the calm lamp page is a red button, “Go back to this one”. Under the page now it says that 1 file, index.html, will go back to how it was."></p>

- Where you are now is saved as a frame first. “Change your mind” opens that frame, so you can go back to it.
- Files that are replaced, or that did not exist yet in that frame, move to a recovery folder. Going back deletes none of them.
- If your agent wrote in the last five seconds, Last Good Take asks you to stop it first. If one of those files changes while it is being moved, Last Good Take puts everything as it was, or lists where it kept the newer version.
- Last Good Take reads your Git repository and never writes to it. During a merge or a rebase, or when the frame comes from a branch whose commits yours does not have, it refuses and says why.

Afterwards your agent still remembers the newer files. The contact sheet has a sentence to copy that tells it to read them again.

## Or ask your agent

While Last Good Take runs, you can write “go back to the one with the calm header” to your agent. Give it the skill in [`skills/lastgoodtake`](skills/lastgoodtake/SKILL.md), which tells it to look at the pictures, say what would change, and go back only when you asked for that. For Claude Code, this adds it:

```sh
mkdir -p ~/.claude/skills/lastgoodtake
curl -fsSL https://raw.githubusercontent.com/romiluz13/lastgoodtake/main/skills/lastgoodtake/SKILL.md -o ~/.claude/skills/lastgoodtake/SKILL.md
```

Or add it with the [skills CLI](https://skills.sh), which also knows other coding agents:

```sh
npx skills add romiluz13/lastgoodtake --skill lastgoodtake
```

Two commands let it look first, and change nothing:

```sh
lastgoodtake frames --json
lastgoodtake back 1 --json
```

The first gives the path of every picture. The second shows what going back to frame 1 would change, and gives that plan a code. To go back, the agent repeats the command with `--confirm CODE`, which is refused if the files changed since.

In one trial, a fresh agent was asked for “the one where there were books next to the lamp”. No prompt mentioned books. It looked at the seven pictures, found the frame and went back in under half a minute. That was one trial, not a benchmark.

## Make a film

“Make a film” on the contact sheet turns the cards into an MP4 of up to 30 seconds. Your prompts stay out of it unless you tick the box. Watch it before you share it, because it shows whatever your pages showed. Some builds of Chromium cannot make the film; Google Chrome can.

## What it keeps, and where

Last Good Take sends your code, prompts and pictures nowhere. Your page still loads whatever it normally loads.

It needs no account and has no npm dependencies. Frames and the recovery folder are kept in `~/.lastgoodtake`, which only your user account can open.

`.env`, `.dev.vars`, `.netrc` and `.pypirc` files, an `.npmrc` that holds a token, SSH and PEM private keys, `.db` and `.sqlite` files, files over 20 MB, `node_modules`, caches and everything Git ignores are left out. A folder without Git also leaves out what its `.gitignore` names, and `dist`, `build`, `out`, `target` and `vendor`. Git submodules are left out too, so going back does not change the files in them.

A secret in a file with another name, such as `secrets.json`, is saved unless Git ignores it. If Git already tracks such a file, it is saved even when `.gitignore` names it. Ignoring a file does not take it out of earlier frames; only `lastgoodtake forget` does. A password written inside your code is saved with that code, one you type in a prompt is saved with that prompt, and one shown on the page is in its picture.

When the same files change every few seconds, as when an app rewrites its own data, frames are saved further apart, up to two minutes, so that they do not fill your disk. An app that writes every ten seconds or slower, or four files or more at uneven times, or other files each time, is not slowed down. With large files it can reach the limit within hours, or within one hour if it writes all the time: at 5 GB for one project Last Good Take stops saving new frames and says so. Ignore such files in Git, and frames leave them out.

`lastgoodtake forget` deletes everything it holds for the project you are in.

## Commands

| Command | What it does |
|---|---|
| `lastgoodtake` | Opens the contact sheet beside a dev server that already runs, or for a folder with `index.html` |
| `lastgoodtake --url http://localhost:3000` | Does the same for an address on this computer |
| `lastgoodtake --page /pricing npm run dev` | Photographs another page than the first one |
| `lastgoodtake --offline npm run dev` | Lets the photographed page load nothing from the internet |
| `lastgoodtake frames` | Lists the frames |
| `lastgoodtake back 1` | Shows what going back to frame 1 would change, and asks before it does |
| `lastgoodtake back --finish` | Finishes going back after an interruption. `--put-back` puts everything as it was instead |
| `lastgoodtake film --prompts` | Makes a film with your prompts in it, once Last Good Take has stopped |
| `lastgoodtake forget` | Deletes everything Last Good Take holds for this project, once it has stopped |
| `lastgoodtake --help` | Lists the rest |

Why it is built the way it is: [moving files](docs/adr/0001-move-never-destroy.md), [choosing files](docs/adr/0002-own-file-list.md), [wrapping the dev server](docs/adr/0003-wrap-the-dev-server.md), [photographing with motion](docs/adr/0004-photograph-normal-motion.md). `node media/make.js` remakes the pictures on this page, and needs ffmpeg and the WebP tools.

[MIT licence](LICENSE). Dimble is not a real lamp.
