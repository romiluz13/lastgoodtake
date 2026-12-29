import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { filesIn, fingerprint, git, gitEnv, gitProject, later, look, open, setEnv, storeHolds, tempDir, write } from './store-helpers.js'

describe('saving frames', () => {
  test('a saved frame is listed, and still listed after the store is opened again', async (t) => {
    const root = tempDir()
    write(root, { 'index.html': '<h1>one</h1>' })
    const store = await open(t, root)
    const frame = await store.save({ prompt: 'a blue header', promptId: 'p1', agent: 'claude', sessions: 1, page: '/' })

    assert.equal(frame.id, 1)
    assert.equal(frame.prompt, 'a blue header')
    assert.equal(frame.shot, false)
    assert.equal(frame.state, 'nopicture')
    assert.equal(frame.back, null)
    // Worked out with git itself: git init, git add, git write-tree on the same folder.
    assert.equal(frame.tree, '12360cd5ca51cd2262e8b4ecdd28b733499e15b4')
    await store.close()

    const again = await open(t, root)
    assert.deepEqual(again.frames(), [frame])
  })
})

const why = (frame, name) => frame.skipped.find((entry) => entry.path === name)?.why

describe('which files a frame holds', () => {
  test("a monorepo opened from a subfolder keeps the root's ignore rules, so .env stays out", async (t) => {
    const root = gitProject()
    write(root, { '.gitignore': '.env\nnode_modules/\nkeys.json\n', 'apps/web/.env': 'SECRET-1', 'apps/web/page.js': 'p' })
    write(root, { 'packages/ui/button.js': 'b', 'keys.json': 'SECRET-2', 'node_modules/x/index.js': 'x' })
    const store = await open(t, path.join(root, 'apps/web'), { home: path.join(path.dirname(root), 'home') })
    const frame = await store.save({})

    assert.equal(store.root, root)
    assert.deepEqual(filesIn(store, frame), ['.gitignore', 'apps/web/page.js', 'packages/ui/button.js'])
    assert.deepEqual(frame.ignored, ['apps/web/.env', 'keys.json', 'node_modules/'])
    assert.equal(storeHolds(store, 'SECRET-'), false)
  })

  test("the project's private excludes and the user's global ignore file count too", async (t) => {
    const root = gitProject()
    const user = tempDir('user')
    write(user, { '.gitconfig': `[core]\n\texcludesFile = ${user}/ignore\n`, ignore: 'global.txt\n' })
    setEnv(t, { HOME: user })
    write(root, { '.git/info/exclude': 'local.txt\n', 'local.txt': 'l', 'global.txt': 'g', 'a.js': 'a' })
    const store = await open(t, root)
    assert.deepEqual(filesIn(store, await store.save({})), ['a.js'])
  })

  test('Git variables inherited from an agent or a hook are not obeyed', async (t) => {
    const root = gitProject()
    const other = gitProject()
    write(root, { 'a.js': 'a' })
    write(other, { 'b.js': 'b' })
    setEnv(t, { GIT_DIR: path.join(other, '.git'), GIT_WORK_TREE: other, GIT_INDEX_FILE: path.join(other, 'index') })
    const store = await open(t, root)
    assert.deepEqual(filesIn(store, await store.save({})), ['a.js'])
    assert.equal(fs.existsSync(path.join(other, 'index')), false)
  })

  for (const committed of [true, false]) {
    test(`an app scaffolded with its own Git, ${committed ? 'with a commit' : 'without a commit yet'}, is saved`, async (t) => {
      for (const root of [gitProject(), tempDir()]) {
        write(root, { 'notes.md': 'n', 'web/.gitignore': 'dist/\n', 'web/src/app.js': 'app', 'web/dist/out.js': 'o' })
        git(path.join(root, 'web'), 'init', '-q', '-b', 'main')
        if (committed) {
          git(path.join(root, 'web'), 'add', 'src')
          git(path.join(root, 'web'), 'commit', '-qm', 'first')
        }
        const store = await open(t, root)
        const frame = await store.save({})
        assert.deepEqual(filesIn(store, frame), ['notes.md', 'web/.gitignore', 'web/src/app.js'])
        assert.deepEqual(frame.ignored, ['web/dist/'])
      }
    })
  }

  test('a nested app that was added as a bare pointer is saved, a declared submodule is skipped by name', async (t) => {
    const root = gitProject()
    for (const name of ['web', 'lib']) {
      write(root, { [`${name}/index.js`]: name })
      git(path.join(root, name), 'init', '-q', '-b', 'main')
      git(path.join(root, name), 'add', '.')
      git(path.join(root, name), 'commit', '-qm', 'first')
    }
    write(root, { '.gitmodules': '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n' })
    git(root, 'add', '.')
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(filesIn(store, frame), ['.gitmodules', 'web/index.js'])
    assert.deepEqual(frame.skipped, [{ path: 'lib/', why: 'a submodule', tracked: true }])
  })

  test('one unreadable file or folder is listed, and everything else is saved', async (t) => {
    const root = gitProject()
    write(root, { 'a.js': 'a', 'locked.txt': 'x', 'closed/b.js': 'b' })
    fs.chmodSync(path.join(root, 'locked.txt'), 0)
    fs.chmodSync(path.join(root, 'closed'), 0)
    t.after(() => fs.chmodSync(path.join(root, 'closed'), 0o755))
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(filesIn(store, frame), ['a.js'])
    assert.deepEqual(frame.skipped, [
      { path: 'closed/', why: 'it cannot be read', tracked: false },
      { path: 'locked.txt', why: 'it cannot be read', tracked: false },
    ])
  })

  test('links are saved as links, so a secret outside the project is never read', async (t) => {
    const root = gitProject()
    const outside = tempDir('outside')
    write(outside, { '.env': 'SECRET-LINKED', 'inner.txt': 'SECRET-BEHIND-FOLDER' })
    write(root, { 'a.js': 'a', 'data/inner.txt': 'harmless' })
    git(root, 'add', '.')
    fs.symlinkSync(path.join(outside, '.env'), path.join(root, 'settings'))
    // Git's index still lists data/inner.txt, which now leads outside the project.
    fs.rmSync(path.join(root, 'data'), { recursive: true })
    fs.symlinkSync(outside, path.join(root, 'data'))
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(filesIn(store, frame), ['a.js', 'data', 'settings'])
    assert.equal(storeHolds(store, 'SECRET-'), false)
  })

  test('a private key inside JSON or indented YAML is recognised too', async (t) => {
    const root = tempDir()
    const body = 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCSECRET'
    write(root, {
      'service.json': `{"private_key": "-----BEGIN PRIVATE KEY-----\\n${body}\\n-----END PRIVATE KEY-----\\n"}`,
      'deploy.yml': `key: |\n    -----BEGIN RSA PRIVATE KEY-----\n    ${body}\n`,
      'docs.md': 'A file starts with `-----BEGIN PRIVATE KEY-----` when it is a key.',
    })
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(filesIn(store, frame), ['docs.md'])
    assert.deepEqual(paths(frame.skipped), ['deploy.yml', 'service.json'])
  })

  test("the outer project's ignore rules also hold inside an app with its own Git", async (t) => {
    const root = gitProject()
    write(root, { '.gitignore': '*.secret\n', 'web/x.secret': 'S', 'web/deep/api/y.secret': 'S', 'web/app.js': 'a' })
    for (const name of ['web', 'web/deep/api']) git(path.join(root, name), 'init', '-q')
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(filesIn(store, frame), ['.gitignore', 'web/app.js'])
    assert.deepEqual(frame.ignored, ['web/deep/api/y.secret', 'web/x.secret'])
  })

  test('a file named like a part of JavaScript does not stop going back', async (t) => {
    const root = tempDir()
    write(root, { constructor: 'c1', toString: 't1', ['__proto__']: 'p1' })
    fs.chmodSync(path.join(root, '__proto__'), 0o600)
    const store = await open(t, root)
    await store.save({})
    for (const name of ['constructor', 'toString', '__proto__']) fs.rmSync(path.join(root, name))
    await back(store, 1)
    assert.deepEqual(fs.readdirSync(root).sort(), ['__proto__', 'constructor', 'toString'])
    assert.equal(fs.statSync(path.join(root, '__proto__')).mode & 0o777, 0o600)
  })

  test('a folder with a .gitignore and no Git obeys it, also in its subfolders', async (t) => {
    const root = tempDir()
    write(root, {
      '.gitignore': 'secrets.json\n*.p12\nprivate/\n', 'index.html': 'x', 'secrets.json': 'SECRET-1', 'cert.p12': 'SECRET-2',
      'private/notes.txt': 'SECRET-3', 'private/deep/more.txt': 'SECRET-4', 'web/.gitignore': 'local.txt\n', 'web/local.txt': 'SECRET-5',
      'web/app.js': 'a', 'dist/out.js': 'o', 'nested/key.p12': 'SECRET-6', 'nested/app.js': 'n',
    })
    git(path.join(root, 'nested'), 'init', '-q')
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(filesIn(store, frame), ['.gitignore', 'index.html', 'nested/app.js', 'web/.gitignore', 'web/app.js'])
    assert.deepEqual(frame.ignored, ['cert.p12', 'nested/key.p12', 'private/', 'secrets.json', 'web/local.txt'])
    assert.deepEqual(frame.skipped, [{ path: 'dist/', why: 'build output', tracked: false }])
    assert.equal(storeHolds(store, 'SECRET-'), false)

    write(root, { 'index.html': 'y' })
    await back(store, 1)
    assert.equal(look(root)['secrets.json'], 'SECRET-1')
    assert.equal(fs.existsSync(path.join(root, '.git')), false)
  })

  test('files where tools keep passwords and tokens are never saved', async (t) => {
    const root = gitProject()
    const secrets = {
      '.netrc': 'machine x password SECRET-1', '.dev.vars': 'KEY=SECRET-2', 'api/.dev.vars.production': 'KEY=SECRET-3',
      '.pypirc': '[pypi]\npassword = SECRET-4', '.npmrc': 'registry=https://r.example/\n//r.example/:_authToken=SECRET-5\n',
      'b/.npmrc': '_auth = "SECRET-6"', 'c/.npmrc': '//r.example/:username=me\n//r.example/:_password=SECRET-7',
      'd/.npmrc': 'registry=https://me:SECRET-8@r.example/',
    }
    const harmless = {
      'e/.npmrc': 'save-exact=true\nalways-auth=true\n; _authToken=none\n//r.example/:_authToken=${NPM_TOKEN}\n',
      '.dev.vars.example': 'KEY=', 'npmrc.md': '_authToken=example',
    }
    write(root, { ...secrets, ...harmless })
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(filesIn(store, frame), Object.keys(harmless).sort())
    assert.deepEqual(frame.skipped.map((entry) => [entry.path, entry.why]), Object.keys(secrets).sort().map((name) => [name, 'a secret']))
    assert.equal(storeHolds(store, 'SECRET-'), false)
  })

  test('odd names, deleted files and pipes do not stop a frame', async (t) => {
    const root = gitProject()
    write(root, { 'line\nbreak.txt': '1', 'quote".txt': '2', 'שלום é.txt': '3', ' lead': '4', 'gone.js': 'x', 'pipe': 'x' })
    git(root, 'add', '.')
    fs.rmSync(path.join(root, 'gone.js'))
    fs.rmSync(path.join(root, 'pipe'))
    execFileSync('mkfifo', [path.join(root, 'pipe')])
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(new Set(filesIn(store, frame)), new Set(['line\nbreak.txt', 'quote".txt', 'שלום é.txt', ' lead']))
    assert.equal(why(frame, 'pipe'), 'not an ordinary file')
  })

  test('secrets, databases and files over 20 MB are never saved, and each is listed with its reason', async (t) => {
    const root = gitProject()
    const key = '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET-KEY\n-----END OPENSSH PRIVATE KEY-----\n'
    write(root, { '.env': 'SECRET-A', 'web/.env.local': 'SECRET-B', '.env.example': 'NAME=', '.env.sample': 'NAME=' })
    write(root, { 'deploy.txt': key, 'cert.pem': `Bag Attributes\n${key}`, id_ed25519: 'SECRET-C', 'id_card.jsx': 'card' })
    write(root, { 'dev.db': 'SECRET-D', 'x.sqlite3': 'SECRET-E', 'x.sqlite3-wal': 'SECRET-F', 'dev.db-journal': 'SECRET-G' })
    write(root, { 'talk.key': 'slides', 'parse.js': 'if (text.includes("BEGIN PRIVATE KEY")) stop()' })
    write(root, { 'big.mov': Buffer.alloc(20 * 1024 * 1024 + 1), 'fits.mov': Buffer.alloc(20 * 1024 * 1024) })
    git(root, 'add', 'dev.db')
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(filesIn(store, frame), ['.env.example', '.env.sample', 'fits.mov', 'id_card.jsx', 'parse.js', 'talk.key'])
    assert.equal(storeHolds(store, 'SECRET-'), false)
    assert.deepEqual(
      frame.skipped.map((entry) => [entry.path, entry.why, entry.tracked]),
      [
        ['.env', 'a secret', false],
        ['big.mov', 'larger than 20 MB', false],
        ['cert.pem', 'a private key', false],
        ['deploy.txt', 'a private key', false],
        ['dev.db', 'a database', true],
        ['dev.db-journal', 'a database', false],
        ['id_ed25519', 'a private key', false],
        ['web/.env.local', 'a secret', false],
        ['x.sqlite3', 'a database', false],
        ['x.sqlite3-wal', 'a database', false],
      ],
    )
  })

  test('with Git, only dependency and cache folders are skipped by name; without Git, build output is too', async (t) => {
    const files = { 'build/tool.js': 'b', 'dist/a.js': 'd', 'vendor/v.js': 'v', 'node_modules/m/i.js': 'm', 'src/.next/n.js': 'n', 'out.js': 'o' }
    const withGit = gitProject()
    write(withGit, files)
    git(withGit, 'add', 'node_modules')
    const one = await open(t, withGit)
    const first = await one.save({})
    assert.deepEqual(filesIn(one, first), ['build/tool.js', 'dist/a.js', 'out.js', 'vendor/v.js'])
    assert.deepEqual(first.skipped, [
      { path: 'node_modules/', why: 'dependencies or cache', tracked: true },
      { path: 'src/.next/', why: 'dependencies or cache', tracked: false },
    ])

    const without = tempDir()
    write(without, files)
    const two = await open(t, without)
    const second = await two.save({})
    assert.deepEqual(filesIn(two, second), ['out.js'])
    assert.deepEqual(second.skipped.map((entry) => entry.path), ['build/', 'dist/', 'node_modules/', 'src/.next/', 'vendor/'])
  })

  test('a file renamed only by upper and lower case is saved under the name it has on disk', async (t) => {
    const root = gitProject()
    write(root, { 'src/button.js': 'b', 'icons/a.svg': 'i' })
    git(root, 'add', '.')
    fs.renameSync(path.join(root, 'src/button.js'), path.join(root, 'src/Button.js'))
    fs.renameSync(path.join(root, 'icons'), path.join(root, 'Icons'))
    const store = await open(t, root)
    assert.deepEqual(filesIn(store, await store.save({})), ['Icons/a.svg', 'src/Button.js'])
  })

  test('when Git fails in a Git project, nothing is saved and the message says why', async (t) => {
    const root = gitProject()
    write(root, { '.git/HEAD': 'nonsense', '.env.old': 'SECRET', 'a.js': 'a' })
    await assert.rejects(open(t, root), (error) => {
      assert.equal(error.code, 'git-failed')
      assert.match(error.message, /not a git repository/)
      return true
    })
  })

  test('the home folder and / are refused', async (t) => {
    const user = tempDir('user')
    setEnv(t, { HOME: user })
    for (const root of [user, '/']) {
      await assert.rejects(open(t, root, { home: path.join(user, '.lastgoodtake') }), { code: 'too-wide' })
    }
  })

  test('a store inside the project is refused, because it would save itself', async (t) => {
    const root = tempDir()
    await assert.rejects(open(t, root, { home: path.join(root, 'store') }), { code: 'home-inside' })
    const alias = path.join(path.dirname(root), 'alias')
    fs.symlinkSync(root, alias)
    await assert.rejects(open(t, root, { home: path.join(alias, 'store') }), { code: 'home-inside' })
    assert.deepEqual(look(root), {})
  })

  test('a frame holds exact bytes, whatever the project tells Git to convert', async (t) => {
    const root = gitProject()
    git(root, 'config', 'filter.loud.clean', 'tr a-z A-Z')
    git(root, 'config', 'core.autocrlf', 'true')
    write(root, { '.gitattributes': '*.txt text eol=crlf filter=loud ident\n', 'a.txt': 'one\r\ntwo\n$Id$\n' })
    const store = await open(t, root)
    const frame = await store.save({})
    write(root, { 'a.txt': 'changed' })
    await store.goBack(frame.id, (await store.plan(frame.id)).digest)
    assert.equal(look(root)['a.txt'], 'one\r\ntwo\n$Id$\n')
  })

  test("the project's own .git is byte for byte the same after saving and going back", async (t) => {
    const root = gitProject()
    write(root, { 'a.js': 'a', 'b.js': 'b' })
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'first')
    // A changed timestamp is what tempts Git to refresh its index.
    fs.utimesSync(path.join(root, 'a.js'), 1, 1)
    const before = fingerprint(path.join(root, '.git'))
    const store = await open(t, root)
    const frame = await store.save({})
    write(root, { 'a.js': 'a2' })
    await store.goBack(frame.id, (await store.plan(frame.id)).digest)
    assert.deepEqual(fingerprint(path.join(root, '.git')), before)
  })
})

describe('going back', () => {
  test('returns the files to the frame, and going back again returns to where you were', async (t) => {
    const root = gitProject()
    write(root, { 'index.html': 'one', 'src/app.js': 'a1', 'old/gone.css': 'x' })
    const first = look(root)
    const store = await open(t, root)
    await store.save({})

    write(root, { 'index.html': 'two', 'src/new.js': 'n' })
    fs.rmSync(path.join(root, 'old'), { recursive: true })
    const second = look(root)

    const plan = await store.plan(1)
    assert.equal(plan.refused, null)
    assert.deepEqual(plan.write, ['index.html', 'old/gone.css'])
    assert.deepEqual(plan.remove, ['src/new.js'])
    const result = await store.goBack(1, plan.digest)
    assert.deepEqual(look(root), first)
    assert.equal(result.frame.back, 1)

    const forward = await store.plan(result.before.id)
    await store.goBack(result.before.id, forward.digest)
    assert.deepEqual(look(root), second)
  })
})

async function back(store, id) {
  const plan = await store.plan(id)
  assert.equal(plan.refused, null)
  return store.goBack(id, plan.digest)
}

const paths = (list) => list.map((entry) => entry.path)

describe('what going back leaves alone', { concurrency: 4 }, () => {
  test('a file the frame ignored is not removed after it stops being ignored', async (t) => {
    const root = gitProject()
    write(root, { '.gitignore': 'keys.json\n', 'keys.json': 'precious', 'a.js': '1' })
    const store = await open(t, root)
    await store.save({})
    write(root, { '.gitignore': '', 'a.js': '2' })
    const plan = await store.plan(1)
    assert.deepEqual(plan.remove, [])
    assert.deepEqual(plan.leftAlone, [{ path: 'keys.json', why: 'the frame did not save it: Git ignored it' }])
    const { leftAlone } = await back(store, 1)
    assert.deepEqual(look(root), { '.gitignore': 'keys.json\n', 'keys.json': 'precious', 'a.js': '1' })
    assert.deepEqual(paths(leftAlone), ['keys.json'])
  })

  test('what Git ignored before going back is not saved after it, until Git ignores it again', async (t) => {
    const root = gitProject()
    write(root, { 'a.js': '1' })
    const store = await open(t, root)
    await store.save({})
    write(root, { 'a.js': '2', 'creds.json': 'SECRET-CREDS', 'logs/x.txt': 'SECRET-LOG', '.gitignore': 'creds.json\nlogs/\n' })
    const { before, frame } = await back(store, 1)
    assert.deepEqual(frame.ignored, ['creds.json', 'logs/'])
    write(root, { 'a.js': '3' })
    const next = await store.save({})
    assert.deepEqual(filesIn(store, next), ['a.js'])
    assert.equal(storeHolds(store, 'SECRET-'), false)

    // Going forward brings the ignore rule back, so the person's own later choice counts again.
    await back(store, before.id)
    write(root, { '.gitignore': 'logs/\n' })
    assert.ok(filesIn(store, await store.save({})).includes('creds.json'))
  })

  test('files that Git would see again are named before anything moves', async (t) => {
    const root = gitProject()
    write(root, { '.gitignore': 'node_modules/\n', 'node_modules/m.js': 'm', 'a.js': '1', 'web/a.js': '1' })
    git(path.join(root, 'web'), 'init', '-q')
    const store = await open(t, root)
    await store.save({})
    write(root, {
      '.gitignore': 'node_modules/\n.env\nservice.json\nlogs/*\nweb/hidden.txt\nkept.json\n', 'a.js': '2', '.env': 'S', 'service.json': 'S',
      'logs/one.txt': 'S', 'logs/two.txt': 'S', 'web/.gitignore': 'token.txt\n', 'web/token.txt': 'S', 'web/hidden.txt': 'S', 'kept.json': 'k',
    })
    git(root, 'add', '-f', 'kept.json')
    const { notes } = await store.plan(1)
    assert.deepEqual(notes, [
      'Git will see these again, because the ignore rules of this frame are older: .env, logs/one.txt, logs/two.txt, service.json, web/hidden.txt, web/token.txt. ' +
        'Last Good Take keeps them out of its frames. Add them to .gitignore before you commit.',
    ])
    await back(store, 1)
    const seen = git(root, 'status', '--porcelain', '-uall')
    for (const name of ['.env', 'logs/one.txt', 'service.json']) assert.ok(seen.includes(name), name)
    assert.ok(!seen.includes('node_modules'))
    assert.deepEqual(fs.readdirSync(store.dir).filter((name) => name.startsWith('rules')), [])
  })

  test('nothing is said about Git when the ignore rules stay, or when there is no Git', async (t) => {
    for (const root of [gitProject(), tempDir()]) {
      write(root, { 'a.js': '1', '.gitignore': 'old.txt\n' })
      const store = await open(t, root)
      await store.save({})
      write(root, { '.env': 'S', 'a.js': '2' })
      if (!fs.existsSync(path.join(root, '.git'))) write(root, { '.gitignore': 'old.txt\nnew.txt\n', 'new.txt': 'S' })
      assert.deepEqual((await store.plan(1)).notes, [])
    }
  })

  test('a folder that cannot be opened refuses in plain words', async (t) => {
    const root = tempDir()
    write(root, { 'closed/a.js': 'a', 'b.js': 'b' })
    const store = await open(t, root)
    await store.save({})
    fs.chmodSync(path.join(root, 'closed'), 0)
    t.after(() => fs.chmodSync(path.join(root, 'closed'), 0o755))
    const { refused } = await store.plan(1)
    assert.equal(refused.code, 'blocked')
    assert.match(refused.message, /closed\/a\.js.*cannot be read/)
  })

  test('a file that is now too large or ignored is not replaced, and everything else goes back', async (t) => {
    const root = gitProject()
    write(root, { 'intro.mov': 'small', 'notes.log': 'old', 'a.js': '1' })
    const store = await open(t, root)
    await store.save({})
    const large = 'x'.repeat(20 * 1024 * 1024 + 1)
    write(root, { 'intro.mov': large, 'notes.log': 'new', 'a.js': '2', '.gitignore': '*.log\n' })
    const { leftAlone, before } = await back(store, 1)
    assert.deepEqual(look(root), { 'intro.mov': large, 'notes.log': 'new', 'a.js': '1' })
    assert.deepEqual(leftAlone, [
      { path: 'intro.mov', why: 'larger than 20 MB' },
      { path: 'notes.log', why: 'Git ignores it' },
    ])
    await back(store, before.id)
    assert.deepEqual(look(root), { 'intro.mov': large, 'notes.log': 'new', 'a.js': '2', '.gitignore': '*.log\n' })
  })

  test('secrets, databases and ignored folders that no frame saved stay and are listed', async (t) => {
    const root = gitProject()
    write(root, { '.gitignore': 'logs/\n', 'a.js': '1' })
    const store = await open(t, root)
    await store.save({})
    write(root, { '.env': 'S', 'dev.db': 'rows', 'logs/today.txt': 'l', 'a.js': '2' })
    const { leftAlone } = await back(store, 1)
    assert.deepEqual(look(root), { '.gitignore': 'logs/\n', 'a.js': '1', '.env': 'S', 'dev.db': 'rows', 'logs/today.txt': 'l' })
    assert.deepEqual(paths(leftAlone), ['.env', 'dev.db', 'logs/'])
  })

  test('a file that returns into a place Git now ignores is not mistaken for new work', async (t) => {
    const root = gitProject()
    write(root, { 'logs/a.txt': '1', 'logs/b.txt': '1' })
    const store = await open(t, root)
    await store.save({})
    fs.rmSync(path.join(root, 'logs/a.txt'))
    write(root, { '.git/info/exclude': 'logs/\n' })
    const { leftAlone } = await back(store, 1)
    assert.deepEqual(look(root), { 'logs/a.txt': '1', 'logs/b.txt': '1' })
    assert.deepEqual(leftAlone.map((entry) => [entry.path, entry.why]), [
      ['logs/', 'Git ignores it'],
      ['logs/b.txt', 'Git ignores it'],
    ])
  })

  test('a file nobody saved, where a folder or a file must go, refuses before anything moves', async (t) => {
    const root = gitProject()
    write(root, { 'data/a.js': 'a', 'page': 'p', 'b.js': '1' })
    const store = await open(t, root)
    await store.save({})
    fs.rmSync(path.join(root, 'data'), { recursive: true })
    fs.rmSync(path.join(root, 'page'))
    write(root, { '.gitignore': 'data\npage/private.txt\n', data: 'mine', 'b.js': '2' })
    const now = look(root)
    const plan = await store.plan(1)
    assert.equal(plan.refused.code, 'blocked')
    assert.match(plan.refused.message, /^data is in the way/)
    await assert.rejects(store.goBack(1, plan.digest), { code: 'blocked' })
    assert.deepEqual(look(root), now)

    fs.rmSync(path.join(root, 'data'))
    write(root, { 'page/private.txt': 'mine', 'page/open.txt': 'o' })
    const second = await store.plan(1)
    assert.equal(second.refused.code, 'blocked')
    assert.match(second.refused.message, /^page\/private.txt is in the way/)
  })
})

describe('shapes a folder can take', { concurrency: 4 }, () => {
  const change = async (t, root, first, second) => {
    first()
    const one = look(root)
    const store = await open(t, root)
    await store.save({})
    second()
    const two = look(root)
    const { before } = await back(store, 1)
    assert.deepEqual(look(root), one)
    await back(store, before.id)
    assert.deepEqual(look(root), two)
    return store
  }
  const at = (root, name) => path.join(root, name)

  test('a rename that only changes upper and lower case', async (t) => {
    const root = gitProject()
    await change(t, root,
      () => write(root, { 'button.js': 'b', 'same.js': 's', 'lib/x.js': 'x' }),
      () => {
        fs.renameSync(at(root, 'button.js'), at(root, 'Button.js'))
        write(root, { 'Button.js': 'changed' })
        fs.renameSync(at(root, 'same.js'), at(root, 'SAME.js'))
        fs.renameSync(at(root, 'lib'), at(root, 'Lib'))
      })
  })

  test('a folder renamed only by case that also holds a secret', async (t) => {
    const root = gitProject()
    write(root, { 'src/a.js': '1', 'src/same.js': 's' })
    const store = await open(t, root)
    await store.save({})
    fs.renameSync(at(root, 'src'), at(root, 'Src'))
    write(root, { 'Src/a.js': '2', 'Src/.env': 'S' })
    const { leftAlone, before } = await back(store, 1)
    assert.deepEqual(look(root), { 'Src/a.js': '1', 'Src/same.js': 's', 'Src/.env': 'S' })
    assert.deepEqual(paths(leftAlone), ['Src/.env'])
    await back(store, before.id)
    assert.deepEqual(look(root), { 'Src/a.js': '2', 'Src/same.js': 's', 'Src/.env': 'S' })
  })

  test('a file that became a folder, and a folder that became a file', async (t) => {
    const root = gitProject()
    await change(t, root,
      () => write(root, { a: 'file', 'b/one.js': '1', 'b/deep/two.js': '2' }),
      () => {
        fs.rmSync(at(root, 'a'))
        fs.rmSync(at(root, 'b'), { recursive: true })
        write(root, { 'a/inner/x.js': 'x', b: 'file' })
      })
  })

  test('empty folders where a file must go do not block it', async (t) => {
    const root = gitProject()
    write(root, { a: 'file' })
    const store = await open(t, root)
    await store.save({})
    fs.rmSync(at(root, 'a'))
    fs.mkdirSync(at(root, 'a/empty/deeper'), { recursive: true })
    await back(store, 1)
    assert.deepEqual(look(root), { a: 'file' })
  })

  test('links to files, links to folders and dangling links', async (t) => {
    const root = gitProject()
    const outside = tempDir('outside')
    write(outside, { 'x.txt': 'not ours' })
    await change(t, root,
      () => {
        write(root, { 'real.txt': 'r', 'was-link': 'plain', 'folder/x.txt': 'ours' })
        fs.symlinkSync('real.txt', at(root, 'link'))
        fs.symlinkSync('nowhere', at(root, 'dangling'))
      },
      () => {
        for (const name of ['link', 'dangling', 'was-link']) fs.rmSync(at(root, name))
        fs.rmSync(at(root, 'folder'), { recursive: true })
        write(root, { link: 'plain now' })
        fs.symlinkSync('real.txt', at(root, 'was-link'))
        fs.symlinkSync(outside, at(root, 'folder'))
      })
    assert.deepEqual(look(outside), { 'x.txt': 'not ours' })
  })

  test('permissions come back, including the ones Git does not keep', async (t) => {
    const root = gitProject()
    write(root, { 'run.sh': '#!/bin/sh', 'private.txt': 'p', 'plain.txt': 'x' })
    const mode = (name) => fs.statSync(at(root, name)).mode & 0o777
    fs.chmodSync(at(root, 'run.sh'), 0o755)
    fs.chmodSync(at(root, 'private.txt'), 0o600)
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual(frame.modes, { 'private.txt': 0o600 })
    fs.chmodSync(at(root, 'run.sh'), 0o644)
    fs.rmSync(at(root, 'private.txt'))
    write(root, { 'plain.txt': 'y' })
    await back(store, 1)
    assert.deepEqual([mode('run.sh'), mode('private.txt'), mode('plain.txt')], [0o755, 0o600, 0o644])
  })
})

describe('when going back is refused', { concurrency: 4 }, () => {
  async function committed(t) {
    const root = gitProject()
    write(root, { 'a.js': '1' })
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'one')
    const store = await open(t, root)
    const frame = await store.save({})
    return { root, store, frame }
  }

  test('newer commits on the same branch, or a branch made since, are allowed and said plainly', async (t) => {
    const { root, store, frame } = await committed(t)
    assert.equal(frame.branch, 'main')
    assert.equal(frame.head, git(root, 'rev-parse', 'HEAD'))
    assert.deepEqual((await store.plan(1)).notes, [])
    write(root, { 'a.js': '2' })
    git(root, 'commit', '-qam', 'two')
    git(root, 'switch', '-qc', 'feature')
    write(root, { 'a.js': '3' })
    git(root, 'commit', '-qam', 'three')
    const plan = await store.plan(1)
    assert.equal(plan.refused, null)
    assert.deepEqual(plan.notes, [
      'You committed 2 times since this frame. Those commits stay; the files will differ from them.',
    ])
    const head = git(root, 'rev-parse', 'HEAD')
    await store.goBack(1, plan.digest)
    assert.deepEqual(look(root), { 'a.js': '1' })
    assert.equal(git(root, 'rev-parse', 'HEAD'), head)
  })

  test('a frame from a branch that went another way is refused with the branch names', async (t) => {
    const { root, store } = await committed(t)
    git(root, 'switch', '-qc', 'feature-x')
    write(root, { 'a.js': 'x' })
    git(root, 'commit', '-qam', 'x')
    const frame = await store.save({})
    git(root, 'switch', '-q', 'main')
    const { refused, digest } = await store.plan(frame.id)
    assert.equal(refused.code, 'other-branch')
    assert.match(refused.message, /feature-x.*main/)
    await assert.rejects(store.goBack(frame.id, digest), { code: 'other-branch' })
    assert.deepEqual(look(root), { 'a.js': '1' })
  })

  test('a frame from before the first commit can be reached after it', async (t) => {
    const root = gitProject()
    write(root, { 'a.js': '1' })
    const store = await open(t, root)
    const frame = await store.save({})
    assert.deepEqual([frame.branch, frame.head, frame.operation], ['main', null, null])
    write(root, { 'a.js': '2' })
    git(root, 'switch', '-qc', 'work')
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'one')
    assert.equal((await store.plan(1)).refused, null)
  })

  test('a merge in progress is refused, and the frame records it', async (t) => {
    const { root, store } = await committed(t)
    git(root, 'switch', '-qc', 'other')
    write(root, { 'a.js': 'theirs' })
    git(root, 'commit', '-qam', 'theirs')
    git(root, 'switch', '-q', 'main')
    write(root, { 'a.js': 'ours' })
    git(root, 'commit', '-qam', 'ours')
    assert.throws(() => git(root, 'merge', 'other'))
    const { refused } = await store.plan(1)
    assert.equal(refused.code, 'operation')
    assert.match(refused.message, /merge is in progress/)
    assert.equal((await store.save({})).operation, 'merge')
  })

  test('files changed in the last 5 seconds mean the agent is still working', async (t) => {
    const root = gitProject()
    write(root, { 'a.js': '1' })
    let ahead = 60_000
    const store = await open(t, root, { now: () => Date.now() + ahead })
    await store.save({})
    write(root, { 'a.js': '2' })
    ahead = 0
    const { refused } = await store.plan(1)
    assert.deepEqual(refused, { code: 'busy', message: 'Your agent is still working. Stop it first.' })
    ahead = 6_000
    const { before } = await back(store, 1)
    // Last Good Take's own writes a moment ago are not the agent's.
    await back(store, before.id)
    assert.deepEqual(look(root), { 'a.js': '2' })
  })

  test('finishing is refused on another branch, and putting back is not', async (t) => {
    const root = gitProject()
    write(root, { 'a.js': '1' })
    git(root, 'add', '.')
    git(root, 'commit', '-qm', 'one')
    git(root, 'switch', '-qc', 'side')
    git(root, 'commit', '-q', '--allow-empty', '-m', 'side')
    const store = await open(t, root)
    await store.save({})
    write(root, { 'a.js': '2' })
    await store.close()
    const script = new URL('./store-kill-child.js', import.meta.url).pathname
    const home = path.join(path.dirname(root), 'home')
    assert.throws(() => execFileSync(process.execPath, [script, root, home, 'back', 'placed a.js'], { stdio: 'ignore' }))
    git(root, 'switch', '-q', 'main')
    const again = await open(t, root)
    await assert.rejects(again.resolve('finish'), { code: 'other-branch' })
    assert.notEqual(again.unfinished(), null)
    await again.resolve('putback')
    assert.deepEqual(look(root), { 'a.js': '2' })
  })

  test('a file dated in the future is not somebody working, and a write to it still is', async (t) => {
    const root = tempDir()
    write(root, { 'a.js': '1', 'logo.svg': 'logo' })
    const future = new Date(Date.now() + 8 * 3600_000)
    fs.utimesSync(path.join(root, 'logo.svg'), future, future)
    let ahead = 60_000
    const store = await open(t, root, { now: () => Date.now() + ahead })
    await store.save({})
    write(root, { 'a.js': '2' })
    assert.equal((await store.plan(1)).refused, null)
    assert.ok((await store.look()).newest <= Date.now())

    ahead = 0
    write(root, { 'logo.svg': 'new logo' })
    fs.utimesSync(path.join(root, 'logo.svg'), future, future)
    assert.equal((await store.plan(1)).refused.code, 'busy')
  })

  test('a list that is out of date is refused, and nothing moves', async (t) => {
    const { root, store } = await committed(t)
    write(root, { 'a.js': '2' })
    const { digest } = await store.plan(1)
    write(root, { 'b.js': 'new' })
    await assert.rejects(store.goBack(1, digest), { code: 'changed' })
    assert.deepEqual(look(root), { 'a.js': '2', 'b.js': 'new' })
    assert.equal(store.frames().length, 1)
  })

  test('a changed manifest or lockfile is reported', async (t) => {
    const { root, store } = await committed(t)
    assert.equal((await store.plan(1)).dependencies, false)
    write(root, { 'web/package-lock.json': '{}' })
    assert.equal((await store.plan(1)).dependencies, true)
  })
})

describe('new work while files move', { concurrency: 4 }, () => {
  async function ready(t, options) {
    const root = gitProject()
    write(root, { 'a.js': 'a1', 'b.js': 'b1', 'gone/c.js': 'c1' })
    const store = await open(t, root, options)
    await store.save({})
    fs.rmSync(path.join(root, 'gone'), { recursive: true })
    write(root, { 'a.js': 'a2', 'b.js': 'b2', 'fresh.js': 'f2' })
    return { root, store, plan: await store.plan(1) }
  }

  // Runs `act` once, the first time `step` happens to `name`.
  function during(step, name, act) {
    let done = false
    return (seenStep, seenName) => {
      if (done || seenStep !== step || seenName !== name) return
      done = true
      act()
    }
  }

  const injected = [
    ['just before the old file is moved out', 'before moving out', 'b.js', 'b.js'],
    ['between moving the old file out and putting the new one in', 'moved out', 'b.js', 'b.js'],
    ['just before the new file is put in', 'before placing', 'b.js', 'b.js'],
    ['into a file that already went back', 'placed', 'a.js', 'a.js'],
    ['into a file that is about to come back', 'before placing', 'gone/c.js', 'gone/c.js'],
  ]
  for (const [when, step, stepName, name] of injected) {
    test(`a write ${when} is left alone and listed, and the rest is put back`, async (t) => {
      let root
      const onStep = during(step, stepName, () => {
        // As editors and agents do it: write beside the file, then rename over it.
        write(root, { [`${name}.tmp`]: 'NEW WORK' })
        fs.renameSync(path.join(root, `${name}.tmp`), path.join(root, name))
        if (step === 'placed') write(root, { 'b.js': 'MORE' })
      })
      const project = await ready(t, { onStep })
      root = project.root
      const start = look(root)
      const stopped = await project.store.goBack(1, project.plan.digest).then(() => null, (error) => error)
      assert.equal(stopped?.code, 'stopped')
      assert.ok(paths(stopped.leftAlone).includes(name), JSON.stringify(stopped.leftAlone))
      const expected = { ...start, [name]: 'NEW WORK' }
      if (step === 'placed') expected['b.js'] = 'MORE'
      assert.deepEqual(look(root), expected)
      assert.equal(project.store.unfinished(), null)
      await project.store.save({})
    })
  }

  test('a write just after everything went back stays and is listed', async (t) => {
    let root
    const onStep = during('placed', 'b.js', () => write(root, { 'a.js': 'NEW WORK' }))
    const project = await ready(t, { onStep })
    root = project.root
    const { leftAlone } = await project.store.goBack(1, project.plan.digest)
    assert.deepEqual(paths(leftAlone), ['a.js'])
    assert.deepEqual(look(root), { 'a.js': 'NEW WORK', 'b.js': 'b1', 'gone/c.js': 'c1' })
  })

  test('when the last frame cannot be written, the message says what moved, where it is and what to do', async (t) => {
    let store
    const shut = (closed) => fs.chmodSync(path.join(store.dir, 'frames'), closed ? 0o500 : 0o700)
    const project = await ready(t, { onStep: during('placed', 'b.js', () => shut(true)) })
    store = project.store
    t.after(() => fs.existsSync(store.dir) && shut(false))
    const says = (error) => {
      assert.equal(error.code, 'unfinished')
      assert.doesNotMatch(error.message, /EACCES|errno|syscall/)
      assert.match(error.message, /files had moved/)
      assert.match(error.message, /no permission/)
      assert.match(error.message, /finish going back, or put everything as it was/i)
      const kept = error.message.match(/kept in (.*?)\. /)[1]
      assert.ok(fs.readdirSync(kept).length > 0, kept)
      return true
    }
    await assert.rejects(store.goBack(1, project.plan.digest), says)
    assert.deepEqual(look(project.root), { 'a.js': 'a1', 'b.js': 'b1', 'gone/c.js': 'c1' })
    await assert.rejects(store.resolve('finish'), says)
    shut(false)
    await store.resolve('finish')
    assert.equal(store.unfinished(), null)
    assert.equal(store.frames().at(-1).back, 1)
  })

  test('when going back cannot start, the message says so in plain words', async (t) => {
    const { root, store, plan } = await ready(t)
    const start = look(root)
    fs.chmodSync(path.join(store.dir, 'recovery'), 0o500)
    await assert.rejects(store.goBack(1, plan.digest), (error) => {
      assert.equal(error.code, 'store')
      assert.doesNotMatch(error.message, /EACCES/)
      assert.match(error.message, /no permission.*Nothing was moved/)
      return true
    })
    fs.chmodSync(path.join(store.dir, 'recovery'), 0o700)
    assert.deepEqual(look(root), start)
    await store.goBack(1, (await store.plan(1)).digest)
  })

  test('when files can neither go back nor return, the message still says where they are', async (t) => {
    let root
    const onStep = during('placed', 'a.js', () => {
      write(root, { 'b.js': 'NEW WORK' })
      fs.chmodSync(root, 0o500)
    })
    const project = await ready(t, { onStep })
    root = project.root
    t.after(() => fs.chmodSync(root, 0o755))
    await assert.rejects(project.store.goBack(1, project.plan.digest), (error) => {
      assert.equal(error.code, 'unfinished')
      assert.doesNotMatch(error.message, /EACCES/)
      assert.ok(error.message.includes(path.join(project.store.dir, 'recovery')))
      return true
    })
    fs.chmodSync(root, 0o755)
    await project.store.resolve('putback')
    assert.deepEqual(look(root), { 'a.js': 'a2', 'b.js': 'NEW WORK', 'fresh.js': 'f2' })
  })

  test('a writer that still holds the old file open is not lost', async (t) => {
    let handle
    const onStep = during('moved out', 'b.js', () => fs.writeSync(handle, 'LATE WORDS'))
    const { root, store, plan } = await ready(t, { onStep })
    handle = fs.openSync(path.join(root, 'a.js'), 'a')
    t.after(() => fs.closeSync(handle))
    const { leftAlone } = await store.goBack(1, plan.digest)
    const kept = leftAlone.find((entry) => entry.path === 'a.js')
    assert.equal(fs.readFileSync(kept.at, 'utf8'), 'a2LATE WORDS')
    assert.equal(look(root)['a.js'], 'a1')
  })

  test('a folder that becomes a link just before a file goes in leads nothing outside', async (t) => {
    const outside = tempDir('outside')
    let root
    const onStep = during('before placing', 'gone/c.js', () => {
      fs.rmdirSync(path.join(root, 'gone'))
      fs.symlinkSync(outside, path.join(root, 'gone'))
    })
    const project = await ready(t, { onStep })
    root = project.root
    await assert.rejects(project.store.goBack(1, project.plan.digest), { code: 'stopped' })
    assert.deepEqual(look(outside), {})
  })

  test('late words in an old file return with it when everything is put back', async (t) => {
    let handle
    let root
    const onStep = during('placed', 'a.js', () => {
      fs.writeSync(handle, ' LATE WORDS')
      write(root, { 'b.js': 'NEW WORK' })
    })
    const project = await ready(t, { onStep })
    root = project.root
    handle = fs.openSync(path.join(root, 'a.js'), 'a')
    t.after(() => fs.closeSync(handle))
    const error = await project.store.goBack(1, project.plan.digest).catch((reason) => reason)
    assert.equal(error.code, 'stopped')
    assert.deepEqual(look(root), { 'a.js': 'a2 LATE WORDS', 'b.js': 'NEW WORK', 'fresh.js': 'f2' })
    assert.deepEqual(paths(error.leftAlone).sort(), ['a.js', 'b.js'])
  })

  test('a write between the list and the before frame stops everything before it starts', async (t) => {
    let root
    let armed = false
    const now = () => {
      if (armed) write(root, { 'b.js': 'NEW WORK' })
      armed = false
      return later()
    }
    const project = await ready(t, { now })
    root = project.root
    armed = true
    await assert.rejects(project.store.goBack(1, project.plan.digest), { code: 'changed' })
    assert.deepEqual(look(root), { 'a.js': 'a2', 'b.js': 'NEW WORK', 'fresh.js': 'f2' })
  })

  test('a folder swapped for a link while files move leads nothing outside the project', async (t) => {
    const outside = tempDir('outside')
    let root
    const onStep = during('journal written', undefined, () => fs.symlinkSync(outside, path.join(root, 'gone')))
    const project = await ready(t, { onStep })
    root = project.root
    await assert.rejects(project.store.goBack(1, project.plan.digest), { code: 'stopped' })
    assert.deepEqual(look(outside), {})
    assert.deepEqual(look(root), { 'a.js': 'a2', 'b.js': 'b2', 'fresh.js': 'f2', gone: `link:${outside}` })
  })

  test('replaced and removed files are kept in the recovery folder', async (t) => {
    const { store, plan } = await ready(t)
    const { recovered } = await store.goBack(1, plan.digest)
    const kept = Object.fromEntries(recovered.map((entry) => [entry.path, fs.readFileSync(entry.at, 'utf8')]))
    assert.deepEqual(kept, { 'a.js': 'a2', 'b.js': 'b2', 'fresh.js': 'f2' })
  })

  test('a person who opens the recovery folder can read which file is which', async (t) => {
    const root = tempDir()
    write(root, { 'a.js': 'a1' })
    const store = await open(t, root)
    await store.save({})
    write(root, { 'a.js': 'a2', 'css/odd\u001b[2J\nname.css': 'x' })
    await store.goBack(1, (await store.plan(1)).digest)
    const [folder] = fs.readdirSync(path.join(store.dir, 'recovery')).map((name) => path.join(store.dir, 'recovery', name))
    assert.equal(fs.readFileSync(path.join(folder, 'files.txt'), 'utf8'), 'old/0  a.js\nold/1  css/odd?[2J?name.css\n')
    assert.equal(fs.readFileSync(path.join(folder, 'old/0'), 'utf8'), 'a2')
    assert.equal(fs.statSync(path.join(folder, 'files.txt')).mode & 0o777, 0o600)
  })
})

describe('a kill in the middle of going back', () => {
  const key = '-----BEGIN PRIVATE KEY-----\n'
  const secondLook = {
    'a.js': 'a2', 'Case.js': 'C2', 'swap-a/x.js': 'x2', 'swap-b': 'file2', link: 'plain2', 'fresh.js': 'f2', 'private.txt': 'p2',
    'left.txt': key,
  }
  const firstLook = {
    'a.js': 'a1', 'case.js': 'c1', 'swap-a': 'file1', 'swap-b/y.js': 'y1', link: 'link:a.js', 'gone/deep/z.js': 'z1', 'private.txt': 'p1',
    'left.txt': key,
  }

  // Without Git in the project, so that a hundred kills do not take minutes.
  async function ready(t) {
    const root = tempDir()
    const { link, ...plain } = firstLook
    write(root, { ...plain, 'left.txt': 'saved once, a private key since' })
    fs.symlinkSync('a.js', path.join(root, 'link'))
    fs.chmodSync(path.join(root, 'private.txt'), 0o600)
    const store = await open(t, root)
    await store.save({})
    for (const name of Object.keys(look(root))) fs.rmSync(path.join(root, name))
    for (const name of ['swap-b', 'gone']) fs.rmSync(path.join(root, name), { recursive: true })
    write(root, secondLook)
    fs.chmodSync(path.join(root, 'private.txt'), 0o600)
    assert.deepEqual(look(root), secondLook)
    await store.close()
    return root
  }

  const child = (root, action, killAt, env = {}) =>
    new Promise((resolve, reject) => {
      const script = new URL('./store-kill-child.js', import.meta.url).pathname
      const args = [script, root, path.join(path.dirname(root), 'home'), action, String(killAt)]
      execFile(process.execPath, args, { env: { ...process.env, ...env } }, (error, stdout, stderr) => {
        if (error && error.signal !== 'SIGKILL') reject(new Error(stderr))
        else resolve({ killed: Boolean(error), output: stdout })
      })
    })

  // Every version that was on disk before must still be somewhere: in the project or in the recovery folder.
  function assertNothingLost(root, store, versions) {
    const everywhere = [...Object.values(look(root)), ...Object.values(look(path.join(store.dir, 'recovery')))]
    for (const version of versions) assert.ok(everywhere.includes(version), `${version} is lost`)
  }

  // Each folder that is done names exactly the files it keeps.
  function assertNamed(store) {
    const recovery = path.join(store.dir, 'recovery')
    for (const folder of fs.readdirSync(recovery).map((name) => path.join(recovery, name))) {
      const { items } = JSON.parse(fs.readFileSync(path.join(folder, 'journal.json'), 'utf8'))
      const kept = ['old', 'out'].flatMap((side) => fs.readdirSync(path.join(folder, side)).map((name) => `${side}/${name}  ${items[Number.parseInt(name, 10)].path}`))
      const named = fs.readFileSync(path.join(folder, 'files.txt'), 'utf8').split('\n').filter(Boolean)
      assert.deepEqual(named.sort(), kept.sort())
    }
  }

  async function everyStep(t, run) {
    const whole = await child(await ready(t), 'back', 0)
    const steps = whole.output.trim().split('\n')
    assert.ok(steps.length > 25, `only ${steps.length} steps`)
    const waiting = steps.map((name, index) => [index + 1, name])
    const worker = async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const [killAt, name] = next
        const root = await ready(t)
        assert.equal((await child(root, 'back', killAt)).killed, true)
        try {
          await run(root, killAt)
        } catch (error) {
          error.message = `killed at step ${killAt} (${name}): ${error.message}`
          throw error
        }
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker))
  }

  for (const [choice, expected] of [['finish', firstLook], ['putback', secondLook]]) {
    test(`at any step, ${choice} ends in a correct folder`, async (t) => {
      await everyStep(t, async (root) => {
        const store = await open(t, root)
        if (store.unfinished()) {
          await assert.rejects(store.save({}), { code: 'unfinished' })
          await assert.rejects(store.forget(), { code: 'unfinished' })
          assert.equal((await store.plan(1)).refused.code, 'unfinished')
          await store.resolve(choice)
          assert.deepEqual(look(root), expected)
        } else assert.ok([firstLook, secondLook].some((whole) => isDeepStrictEqual(look(root), whole)))
        assert.equal(store.unfinished(), null)
        assert.equal(fs.statSync(path.join(root, 'private.txt')).mode & 0o777, 0o600)
        assertNothingLost(root, store, Object.values(secondLook))
        assertNamed(store)
        await store.save({})
        await store.close()
      })
    })
  }

  test('at any step, work done before choosing is left alone and listed', async (t) => {
    await everyStep(t, async (root, killAt) => {
      // An hour of new work in a file that was changing, in one that was leaving and in one that was coming.
      const names = ['a.js', 'fresh.js', 'gone/deep/z.js']
      write(root, Object.fromEntries(names.map((name) => [name, `NEW ${name}`])))
      const store = await open(t, root)
      if (store.unfinished()) {
        const { leftAlone } = await store.resolve(killAt % 2 ? 'finish' : 'putback')
        for (const name of names) assert.ok(paths(leftAlone).includes(name), `${name} is not listed`)
      }
      for (const name of names) assert.equal(look(root)[name], `NEW ${name}`)
      assertNothingLost(root, store, Object.values(secondLook).filter((text) => text !== 'a2' && text !== 'f2'))
      await store.close()
    })
  })

  test('a folder renamed only by case that holds a secret ends right after a kill at any step', async (t) => {
    const project = async () => {
      const root = tempDir()
      write(root, { 'src/a.js': '1' })
      const store = await open(t, root)
      await store.save({})
      fs.renameSync(path.join(root, 'src'), path.join(root, 'Src'))
      write(root, { 'Src/a.js': '2', 'Src/.env': 'S' })
      await store.close()
      return root
    }
    const steps = (await child(await project(), 'back', 0)).output.trim().split('\n').length
    for (let killAt = 1; killAt <= steps; killAt += 1) {
      for (const [choice, text] of [['finish', '1'], ['putback', '2']]) {
        const root = await project()
        await child(root, 'back', killAt)
        const store = await open(t, root)
        if (!store.unfinished()) continue
        const { leftAlone } = await store.resolve(choice)
        assert.deepEqual(look(root), { 'Src/a.js': text, 'Src/.env': 'S' }, `${choice} after step ${killAt}`)
        assert.deepEqual(paths(leftAlone).filter((name) => name !== 'Src/.env'), [])
      }
    }
  })

  for (const choice of ['finish', 'putback']) {
    test(`new work caught by a move and then a kill returns to its place with ${choice}`, async (t) => {
      const root = await ready(t)
      const { killed } = await child(root, 'back', 'moved out a.js', { WRITE_AT: 'before moving out a.js', WRITE: 'a.js' })
      assert.equal(killed, true)
      assert.equal(look(root)['a.js'], undefined)
      const store = await open(t, root)
      const { leftAlone } = await store.resolve(choice)
      assert.equal(look(root)['a.js'], 'NEW WORK')
      assert.ok(paths(leftAlone).includes('a.js'))
    })
  }

  test('an edit after a kill during put back is listed, and every place it names exists', async (t) => {
    const root = await ready(t)
    assert.equal((await child(root, 'back', 'placed a.js')).killed, true)
    assert.equal((await child(root, 'putback', 'placed a.js')).killed, true)
    write(root, { 'a.js': 'NEW WORK' })
    const store = await open(t, root)
    const { leftAlone } = await store.resolve('putback')
    assert.equal(look(root)['a.js'], 'NEW WORK')
    assert.ok(paths(leftAlone).includes('a.js'))
    for (const entry of leftAlone) assert.ok(!entry.at || fs.existsSync(entry.at), `${entry.at} is not there`)
  })

  test('again and again while finishing or putting back, it still ends in a correct folder', async (t) => {
    for (const [first, choices] of [[12, ['putback', 'finish']], [20, ['finish', 'putback']], [26, ['putback', 'putback']]]) {
      const root = await ready(t)
      assert.equal((await child(root, 'back', first)).killed, true)
      let last
      for (let killAt = 1; ; killAt += 1) {
        const { killed, output } = await child(root, choices[killAt % 2], killAt)
        if (!output.includes('nothing to do')) last = choices[killAt % 2]
        if (!killed) break
      }
      const store = await open(t, root)
      assert.equal(store.unfinished(), null)
      assert.deepEqual(look(root), last === 'finish' ? firstLook : secondLook)
      assertNothingLost(root, store, Object.values(secondLook))
    }
  })
})

describe('work that blocks putting things back', () => {
  test('a folder with new work stays, and the file it displaced is kept and named', async (t) => {
    const root = gitProject()
    write(root, { 'spot/one.js': '1', 'z.js': 'z1' })
    let act = () => {}
    const onStep = (step, name) => act(step, name)
    const store = await open(t, root, { onStep })
    await store.save({})
    fs.rmSync(path.join(root, 'spot'), { recursive: true })
    write(root, { spot: 'file work', 'z.js': 'z2' })
    act = (step, name) => {
      if (step !== 'second name removed' || name !== 'spot/one.js') return
      write(root, { 'spot/mine.js': 'NEW WORK', 'z.js': 'NEW Z' })
    }
    const plan = await store.plan(1)
    const error = await store.goBack(1, plan.digest).catch((reason) => reason)
    assert.equal(error.code, 'stopped')
    assert.deepEqual(look(root), { 'spot/mine.js': 'NEW WORK', 'z.js': 'NEW Z' })
    const spot = error.leftAlone.find((entry) => entry.path === 'spot')
    assert.equal(fs.readFileSync(spot.at, 'utf8'), 'file work')
  })
})

describe('one store, one owner', { concurrency: 4 }, () => {
  test('a second Last Good Take for the same project is refused and told who holds it', async (t) => {
    const root = tempDir()
    const store = await open(t, root)
    await assert.rejects(open(t, root), (error) => {
      assert.equal(error.code, 'locked')
      assert.equal(error.pid, process.pid)
      return true
    })
    await store.close()
    await (await open(t, root)).save({})
  })

  test('a lock left by a killed process does not keep anybody out, and only one of many takes it over', async (t) => {
    const root = tempDir()
    const store = await open(t, root)
    const lock = path.join(store.dir, 'lock')
    await store.close()
    const dead = execFileSync(process.execPath, ['-p', 'process.pid']).toString().trim()
    // The second case is a number that now belongs to another process: this one.
    for (const [pid, startedAt] of [[dead, 'long ago'], [process.pid, 'Thu Jan  1 00:00:00 1970']]) {
      fs.writeFileSync(lock, JSON.stringify({ pid: Number(pid), startedAt }))
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => open(t, root)))
      const opened = results.filter((result) => result.status === 'fulfilled')
      assert.equal(opened.length, 1)
      await opened[0].value.close()
    }
  })

  test('a process in another time zone respects the lock', async (t) => {
    const root = tempDir()
    const store = await open(t, root)
    const script = new URL('./store-kill-child.js', import.meta.url).pathname
    for (const TZ of ['UTC', 'Asia/Tokyo']) {
      assert.throws(
        () => execFileSync(process.execPath, [script, root, path.dirname(store.dir), 'finish', '0'], { env: { ...process.env, TZ } }),
        (error) => /already running/.test(error.stderr),
      )
    }
  })

  test('an empty lock file, as a power cut can leave, keeps nobody out', async (t) => {
    const root = tempDir()
    const store = await open(t, root)
    await store.close()
    fs.writeFileSync(path.join(store.dir, 'lock'), '')
    await (await open(t, root)).save({})
  })

  test('one project opened in other letters is still one project', async (t) => {
    const root = tempDir()
    if (!fs.existsSync(root.toUpperCase())) return t.skip('this disk tells letters apart')
    await open(t, root)
    await assert.rejects(open(t, path.join(path.dirname(root), 'PROJECT')), { code: 'locked' })
  })

  test("a folder of the person's own that has our name is not touched", async (t) => {
    const root = tempDir()
    write(root, { '.lastgoodtake-moving/mine/new/work.txt': 'mine', 'lib/new/work.txt': 'lib' })
    fs.symlinkSync('../lib', path.join(root, '.lastgoodtake-moving/x'))
    const now = look(root)
    await open(t, root)
    assert.deepEqual(look(root), now)
  })

  test('frames survive the harshest Git clean-up of the store', async (t) => {
    const root = tempDir()
    write(root, { 'a.js': '1' })
    const store = await open(t, root)
    await store.save({})
    execFileSync('git', ['--git-dir=' + path.join(store.dir, 'repo.git'), 'gc', '-q', '--prune=now'], { env: gitEnv() })
    write(root, { 'a.js': '2' })
    await back(store, 1)
    assert.deepEqual(look(root), { 'a.js': '1' })
  })

  test('a store that was closed does nothing more', async (t) => {
    const store = await open(t, tempDir())
    await store.close()
    await assert.rejects(store.save({}), { code: 'closed' })
  })

  test('everything in the store is private to the person', async (t) => {
    const root = gitProject()
    write(root, { 'a.js': 'a' })
    const store = await open(t, root)
    await store.save({})
    await store.attachShot(1, Buffer.from('picture'), 'ok')
    for (const entry of ['', ...fs.readdirSync(store.dir, { recursive: true })]) {
      const stat = fs.statSync(path.join(store.dir, entry))
      assert.equal(stat.mode & 0o077, 0, `${entry} is ${(stat.mode & 0o777).toString(8)}`)
    }
  })

  test('forget deletes everything held for this project and nothing of the project or its neighbours', async (t) => {
    const [root, other] = [tempDir(), tempDir('other')]
    const home = path.join(path.dirname(root), 'home')
    write(root, { 'a.js': 'a' })
    const neighbour = await open(t, other, { home })
    const store = await open(t, root, { home })
    await store.save({})
    assert.ok(store.size() > 0)
    await store.forget()
    assert.equal(fs.existsSync(store.dir), false)
    assert.deepEqual(look(root), { 'a.js': 'a' })
    assert.ok(fs.existsSync(neighbour.dir))
    assert.deepEqual((await open(t, root, { home })).frames(), [])
  })
})

describe('pictures', () => {
  test('a picture is attached to its frame and found again', async (t) => {
    const root = tempDir()
    const store = await open(t, root)
    await store.save({})
    await store.save({})
    const frame = await store.attachShot(1, Buffer.from('picture'), 'ok')
    assert.deepEqual([frame.shot, frame.state], [true, 'ok'])
    assert.equal(fs.readFileSync(store.shotPath(1), 'utf8'), 'picture')
    await store.attachShot(2, null, 'broken')
    await store.close()
    const again = await open(t, root)
    assert.deepEqual(again.frames().map((entry) => [entry.shot, entry.state]), [[true, 'ok'], [false, 'broken']])
  })

  test('a frame can also keep its whole page, the reason, and the page that was really shown', async (t) => {
    const root = tempDir()
    const store = await open(t, root)
    await store.save({ page: '/' })
    await store.save({ page: '/' })
    const full = Buffer.from('whole page')
    await store.attachShot(1, Buffer.from('top'), 'broken', { full, reason: 'The page answered with error 500.', page: '/en' })
    await store.attachShot(2, Buffer.from('top'), 'ok')
    assert.equal(fs.readFileSync(store.fullPath(1), 'utf8'), 'whole page')
    assert.equal(fs.statSync(store.fullPath(1)).mode & 0o077, 0)
    assert.deepEqual(
      store.frames().map(({ full, reason, page }) => ({ full, reason, page })),
      [{ full: true, reason: 'The page answered with error 500.', page: '/en' }, { full: false, reason: null, page: '/' }],
    )
  })

  test('looking tells when a file was last written, also when its words are the same again', async (t) => {
    const root = tempDir()
    write(root, { 'a.js': 'one' })
    const store = await open(t, root)
    const { tree } = await store.save({})
    const since = Date.now()
    write(root, { 'a.js': 'two' })
    write(root, { 'a.js': 'one' })
    const seen = await store.look()
    assert.equal(seen.tree, tree)
    assert.ok(seen.newest >= since - 1, `${seen.newest} is before ${since}`)
  })
})

describe('hashes that are reused', { concurrency: 4 }, () => {
  test('a change that keeps size and time is still seen', async (t) => {
    const root = tempDir()
    write(root, { 'a.js': 'aaaa' })
    const file = path.join(root, 'a.js')
    fs.utimesSync(file, 1000, 1000)
    const store = await open(t, root)
    const first = await store.save({})
    write(root, { 'a.js': 'bbbb' })
    fs.utimesSync(file, 1000, 1000)
    assert.notEqual((await store.save({})).tree, first.tree)

    // The same once the first hash is old enough to be reused.
    await new Promise((resolve) => setTimeout(resolve, 2100))
    const settled = await store.save({})
    write(root, { 'a.js': 'cccc' })
    fs.utimesSync(file, 1000, 1000)
    assert.notEqual(await store.treeNow(), settled.tree)
  })

  test('the hash of a file dated in the future is reused, until the file changes', async (t) => {
    const root = tempDir()
    write(root, { 'logo.svg': 'logo' })
    const file = path.join(root, 'logo.svg')
    const future = new Date(Date.now() + 8 * 3600_000)
    fs.utimesSync(file, future, future)
    await new Promise((resolve) => setTimeout(resolve, 2100))
    const store = await open(t, root)
    const first = await store.save({})
    // Whether a hash is reused shows only in the time it takes, so look at what the store remembers.
    const remembered = JSON.parse(fs.readFileSync(path.join(store.dir, 'cache.json'), 'utf8'))
    assert.deepEqual(remembered.map(([name]) => name), ['logo.svg'])

    write(root, { 'logo.svg': 'LOGO' })
    fs.utimesSync(file, future, future)
    assert.notEqual((await store.save({})).tree, first.tree)
  })

  test('looking at the files without saving them never makes a later frame incomplete', async (t) => {
    const root = tempDir()
    write(root, { 'a.js': 'one' })
    await new Promise((resolve) => setTimeout(resolve, 2100))
    const store = await open(t, root)
    const seen = await store.treeNow()
    assert.equal((await store.save({})).tree, seen)
    write(root, { 'a.js': 'two' })
    await back(store, 1)
    assert.deepEqual(look(root), { 'a.js': 'one' })
  })

  test('saves asked for at the same moment are taken one after the other', async (t) => {
    const root = tempDir()
    write(root, { 'a.js': 'one' })
    const store = await open(t, root)
    const saved = await Promise.all([store.save({}), store.treeNow(), store.save({}), store.save({})])
    assert.deepEqual([saved[0].id, saved[2].id, saved[3].id], [1, 2, 3])
  })
})

describe('a project on another disk than the store', { skip: process.platform !== 'darwin' && 'needs hdiutil' }, () => {
  function disk(t, format) {
    const place = tempDir('disk')
    const image = path.join(place, 'disk.dmg')
    const mount = path.join(place, 'mounted')
    fs.mkdirSync(mount)
    execFileSync('hdiutil', ['create', '-quiet', '-size', '30m', '-fs', format, '-volname', 'goodtake', image])
    execFileSync('hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', mount, image])
    t.after(() => execFileSync('hdiutil', ['detach', '-quiet', '-force', mount]))
    const root = path.join(mount, 'project')
    fs.mkdirSync(root)
    return root
  }
  test('on a disk that keeps time in whole seconds, two versions within one second are told apart', async (t) => {
    const root = disk(t, 'HFS+')
    const store = await open(t, root, { home: path.join(tempDir(), 'home') })
    await store.save({})
    await new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000)))
    write(root, { 'a.js': 'one' })
    const first = await store.treeNow()
    const saved = await store.save({})
    write(root, { 'a.js': 'two' })
    assert.equal(saved.tree, first)
    assert.notEqual(await store.treeNow(), first)
  })

  const files = { 'a.js': 'a1', 'gone/b.js': 'b1', 'keep.js': 'k' }
  const changed = { 'a.js': 'a2', 'fresh.js': 'f2', 'keep.js': 'k' }

  async function ready(t, options) {
    const root = disk(t, 'APFS')
    const home = path.join(tempDir(), 'home')
    git(root, 'init', '-q', '-b', 'main')
    write(root, files)
    const store = await open(t, root, { home, ...options })
    await store.save({})
    fs.rmSync(path.join(root, 'gone'), { recursive: true })
    write(root, changed)
    assert.notEqual(fs.statSync(root).dev, fs.statSync(store.dir).dev)
    return { root, home, store }
  }

  test('files go back, what they replaced ends up in the store, and the project is left clean', async (t) => {
    const during = []
    let root
    const onStep = (step) => {
      if (step === 'moved out') during.push(...fs.readdirSync(root).filter((name) => name.startsWith('.lastgoodtake')))
    }
    const project = await ready(t, { onStep })
    root = project.root
    const { recovered, frame } = await back(project.store, 1)
    assert.ok(during.includes('.lastgoodtake-moving'))
    assert.deepEqual(look(root), files)
    assert.deepEqual(filesIn(project.store, frame), Object.keys(files).sort())
    const kept = Object.fromEntries(recovered.map((entry) => [entry.path, fs.readFileSync(entry.at, 'utf8')]))
    assert.deepEqual(kept, { 'a.js': 'a2', 'fresh.js': 'f2' })
    assert.ok(recovered.every((entry) => entry.at.startsWith(project.store.dir)))
  })

  test('words written while an old file is copied to the store are kept', async (t) => {
    let handle
    let written = false
    const onStep = (step, name) => {
      if (name !== 'a.js' || written || step !== 'kept in the store') return
      written = true
      fs.writeSync(handle, ' LATE WORDS')
    }
    const { root, store } = await ready(t, { onStep })
    handle = fs.openSync(path.join(root, 'a.js'), 'a')
    const { recovered } = await back(store, 1)
    fs.closeSync(handle)
    const kept = recovered.filter((entry) => entry.path === 'a.js').map((entry) => fs.readFileSync(entry.at, 'utf8'))
    assert.ok(kept.includes('a2 LATE WORDS'), JSON.stringify(kept))
    assert.equal(fs.existsSync(path.join(root, '.lastgoodtake-moving')), false)
  })

  test('a kill at any step can be finished or put back', async (t) => {
    const { root, home, store } = await ready(t)
    await store.close()
    const script = new URL('./store-kill-child.js', import.meta.url).pathname
    const run = (action, killAt) => {
      try {
        execFileSync(process.execPath, [script, root, home, action, String(killAt)], { stdio: ['ignore', 'pipe', 'inherit'] })
        return false
      } catch (error) {
        assert.equal(error.signal, 'SIGKILL')
        return true
      }
    }
    for (let killAt = 1; ; killAt += 1) {
      const killed = run('back', killAt)
      if (!killed) break
      const again = await open(t, root, { home })
      // Alternate, and get the folder back to `changed` for the next kill.
      if (again.unfinished()) {
        const choice = killAt % 2 ? 'finish' : 'putback'
        await again.resolve(choice)
        assert.deepEqual(look(root), choice === 'finish' ? files : changed, `killed at step ${killAt}, then ${choice}`)
      }
      await again.close()
      fs.rmSync(path.join(root, 'gone'), { recursive: true, force: true })
      write(root, changed)
    }
    assert.deepEqual(look(root), files)
  })

  test('a disk that cannot give a file two names is refused before anything moves', async (t) => {
    const root = disk(t, 'ExFAT')
    write(root, { 'a.js': 'a1' })
    const store = await open(t, root, { home: path.join(tempDir(), 'home') })
    await store.save({})
    write(root, { 'a.js': 'a2' })
    const now = look(root)
    const { digest } = await store.plan(1)
    await assert.rejects(store.goBack(1, digest), { code: 'no-links' })
    assert.deepEqual(look(root), now)
    assert.equal(store.unfinished(), null)
  })
})
