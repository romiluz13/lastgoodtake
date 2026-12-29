# Last Good Take builds its own file list instead of using `git add -A`

`git add -A` saves nothing at all when it meets one unreadable file or a nested repository without a commit, and saves only a pointer for a nested repository with one. Run from a subfolder it also ignores the parent `.gitignore`, which saved a `.env` in a probe. Last Good Take asks the project's own Git which files count, adds its own never-save list, and records every file it skipped with the reason.
