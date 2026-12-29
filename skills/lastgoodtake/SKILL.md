---
name: lastgoodtake
description: Go back to how a web app looked at an earlier prompt, with the `lastgoodtake` command. Use when the person asks to go back to an earlier look ("the one with the calm header", "three prompts ago"), to undo that, or to see how their page looked before.
---

# Last Good Take

Last Good Take saves a **frame** of the project at every prompt: its files, and a picture of the page. The person sees the frames on a contact sheet in their browser. You use the same frames through the command, whether or not Last Good Take is running.

Going back changes the person's files, so it is theirs to ask for. Run `--confirm` only when the person asked, in this conversation, to go back. When you think an earlier frame was better, say so and let them decide.

Run every command inside the project, with `--json`. Each prints one JSON value, and exits with 1 when refused. If `lastgoodtake` is not found, use `npx lastgoodtake` in its place.

## Go back

1. **Find the frame.** `lastgoodtake frames --json` lists them, oldest first. Narrow by `prompt` and `at`, then open the `picture` files and look: the person describes what they saw, and only the picture shows that. `fullPicture` is the whole page, when it is longer than the window. A frame whose `state` is `broken` shows an error. `same` looks like the frame before it. A frame with a `back` number is the result of going back to that frame. Among frames that look alike, take the last one of that prompt. Done when one look matches the person's words; when two different looks do, or none does, tell the person what you see and ask.
2. **See the plan.** `lastgoodtake back NUMBER --json` changes nothing. `write` lists the files that return, `remove` the files that leave the folder and are kept in the recovery folder, `leftAlone` what stays as it is and why, and `notes` what else to know. Tell the person which frame you chose and what will change. When `write` and `remove` are both empty, the files are already like that, and you are done. Their request is the go-ahead when it clearly means this frame; wait for a yes when you had to guess, or when the plan holds something they may not expect, such as work of theirs in `remove`. Done when they know the plan and have asked for it.
3. **Go back.** `lastgoodtake back NUMBER --confirm DIGEST --json`, with the `digest` of the plan you just told them about. Done when it exits with 0.
4. **Follow `next`.** Your memory of the files is now wrong: read each file again before you edit it. Done when you have done all that `next` says, and told the person what was left alone and that `lastgoodtake back BEFORE` returns to where they were, with the number in `before`.

## When it is refused

The reason is in `refused` of a plan, or in `error`. Nothing was moved, unless the message says otherwise.

- `busy`: a file changed in the last 5 seconds. That may have been you. Stop writing, wait 6 seconds and ask for the plan again. When it is still busy, something else is writing: tell the person.
- `changed`: files changed since the plan. Start again at step 2.
- `unfinished`: an earlier going back was interrupted. Ask the person which they want: `lastgoodtake back --finish --json`, or `lastgoodtake back --put-back --json` for everything as it was before it. Then do step 4.
- `no-answer`: Last Good Take stopped while you were asking, perhaps halfway. Ask for the plan again: `unfinished` means halfway, and empty `write` and `remove` mean that it did go back, so do step 4.
- `locked`: another command is using the frames, or Last Good Take is starting or stopping. Wait a few seconds and ask again.
- `EACCES`, `EPERM`: your sandbox keeps the command from the Last Good Take folder. Ask the person to let you run it outside the sandbox.
- Anything else: give the person the `message` as it is.
