# Bound what Last Good Take keeps, and widen what it never saves

An app that rewrites a file every few seconds made the store grow by 6.9 GB an hour, silently. Stopping is wrong too: a person who edits the same file by hand looks the same from outside.

- Frames are saved as they come. Only when every changed file also changed in each of the last eight frames of a card does the wait between frames double, up to two minutes. With more than three such files that takes the steady rhythm of an app too.
- A finished state should not be skipped: the wait ends after ten quiet seconds, when any other file changes, when a new prompt arrives, before going back, and when Last Good Take closes. (The first version of this rule waited whatever had changed, and lost finished states. A reviewer found it.)
- When an app rather than a person seems to be writing them, the contact sheet names up to three of these files and says they can be added to `.gitignore`. It never advises that for a file Git tracks.
- At 5 GB for one project Last Good Take stops saving new frames and says so. Going back still works, with its before frame.

Never saved, in addition to `.env` files, private keys and databases: `.netrc`, `.dev.vars`, `.pypirc`, and an `.npmrc` that holds a token or password. In a folder with a `.gitignore` and no Git repository, the `.gitignore` is obeyed.

Going back to a frame with an older `.gitignore` can make a secret visible to Git again. The plan names those files before anything moves.

## Known gaps

Found by the last review and left for the next version, because none of them touches a project's files:

- An app keeps writing its own file, no prompt is known (agents other than Claude Code and Codex), and the work goes on in a file that also changed in each of the last eight frames: a finished look can still be missed.
- An app that rewrites four files or more without a steady rhythm, or other files each time, is not slowed down. With 10 MB every three seconds that is up to 7 GB an hour, so the 5 GB limit stops new frames after about 45 minutes. An app that writes every ten seconds or slower gets every state saved, whatever the number of files.
- When Last Good Take is closed, a last change is not saved if macOS has not reported it yet, or if saving takes longer than two seconds.
- Under heavy load macOS sometimes does not report a change, and it never reports writes to a file that a program holds open, such as a log. Last Good Take looks at the files by itself every 15 seconds and saves what it finds, but a state that was replaced before that look is in no frame.
