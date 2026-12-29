# Going back moves files, it never overwrites or deletes them

`git checkout-index -f` would restore files in one command, but in a probe it deleted a folder holding an unsaved file and reported success. Agents also keep writing while people press the button. So Last Good Take keeps a journal, re-hashes each file just before touching it, moves the old file to a recovery folder, checks what it moved, and links the new one into place. `link` fails when a file is already there, while `rename` would silently replace it. It is slower and more code, and a crash at any step can be finished or put back.

If a file Last Good Take no longer saves (a new `.gitignore` line, for example) sits where a frame's file must go, that file is left alone and listed, and the rest goes back. Refusing instead would block every earlier frame after one new ignore line.
