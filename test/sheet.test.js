import assert from 'node:assert/strict'
import fs from 'node:fs'
import { describe, test } from 'node:test'
import { DEV_SERVER, lastgoodtake, visit } from './browser.js'
import { serveSheet } from '../src/server.js'
import { page, project, quiet, until } from './sheet-helpers.js'

const good = page('A small lamp', 'honeydew')
const loud = page('POP!', 'gold')
const cards = `[...document.querySelectorAll('#cards .words')].map((words) => words.textContent)`
const onNow = `document.querySelector('#cards [aria-current] .words').textContent`

describe('the contact sheet', { concurrency: 5 }, () => {
  test('with a mouse: start, two prompts, two cards, compare, go back, change your mind', async (t) => {
    const app = project({ 'index.html': page('Empty page') })
    const run = await lastgoodtake(t, app)
    await visit(await run.url(), async (person) => {
      await person.sees('When you started Last Good Take')
      await person.sees('Every prompt adds a card here')
      await person.pictures(1)
      app.prompt('A page for our lamp.')
      app.write({ 'index.html': good })
      await person.sees('“A page for our lamp.”')
      await person.pictures(2)
      app.prompt('Make it pop.')
      app.write({ 'index.html': loud, 'pop.css': 'b{}' })
      await person.sees('“Make it pop.”')
      await person.sees('2 prompts ago')
      await person.pictures(3)
      assert.deepEqual(await person.evaluate(cards), ['“Make it pop.”', '“A page for our lamp.”', 'When you started Last Good Take'])
      await quiet()

      await person.click('A page for our lamp.')
      await person.sees('Go back to this one')
      await person.sees('1 file will go back to how it was')
      await person.sees('pop.css')
      assert.equal(app.read('index.html'), loud)
      await person.click('Go back to this one')
      await person.sees('You are back at “A page for our lamp.”')
      assert.equal(app.read('index.html'), good)
      await person.sees('The page looks as it did in frame 2.')
      assert.equal(await person.evaluate(onNow), '“A page for our lamp.”')
      await person.sees('Set aside')
      const numbers = `[...document.querySelectorAll('#cards .edge')].map((edge) => edge.textContent)`
      assert.deepEqual(await person.evaluate(numbers), ['3', '2', '1'], 'frames keep the numbers people saw')
      await person.sees('I restored the files to an earlier version. Re-read them before editing.')

      await person.click('Change your mind')
      await person.sees('2 files will go back to how they were')
      await person.click('Go back to this one')
      await person.sees('You are back at “Make it pop.”')
      assert.equal(app.read('index.html'), loud)
      assert.equal(app.read('pop.css'), 'b{}')
      // It is announced as soon as it is done, a moment before the cards are drawn again.
      await until('the card of now', async () => (await person.evaluate(onNow)) === '“Make it pop.”')
      const times = `[...document.querySelectorAll('#cards .when')].map((when) => when.textContent.split(',')[0])`
      assert.deepEqual(await person.evaluate(times), ['Now', '1 prompt ago', '2 prompts ago'], 'nothing is set aside any more')
    })
    assert.equal(await run.stop('SIGTERM') !== null, true)
  })

  test('four cards never leave the oldest alone on a second row', async (t) => {
    const app = project({ 'index.html': good })
    const run = await lastgoodtake(t, app)
    await visit(await run.url(), async (person) => {
      await person.pictures(1)
      for (const width of [800, 1000, 1200, 1300, 1310, 1311, 1440]) {
        await person.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
        const rows = await person.evaluate(`(() => {
          const cards = document.getElementById('cards')
          const one = cards.firstElementChild
          cards.replaceChildren(...[1, 2, 3, 4].map(() => one.cloneNode(true)))
          return Object.values(Object.groupBy([...cards.children], (card) => card.offsetTop)).map((row) => row.length).join()
        })()`)
        assert.ok(['4', '2,2'].includes(rows), `at ${width} pixels the rows hold ${rows}`)
      }
    })
  })

  test('with a keyboard only, and with reduced motion', async (t) => {
    const app = project({ 'index.html': good })
    const run = await lastgoodtake(t, app)
    await visit(await run.url(), async (person) => {
      await person.sees('When you started Last Good Take')
      await person.pictures(1)
      app.prompt('Make it pop.')
      app.write({ 'index.html': loud })
      await person.sees('1 prompt ago')
      await quiet()
      await person.tabTo('Make it pop.')
      await person.press('ArrowRight')
      await person.press('Enter')
      await person.sees('1 file will go back')
      await person.press('ArrowLeft')
      await person.sees('Your files are like this now.')
      await person.press('ArrowRight')
      await person.sees('1 file will go back')
      await person.press('Escape')
      await until('the focus to be on its card again', () => person.evaluate(`document.activeElement.closest('#cards') && document.activeElement.innerText.includes('When you started Last Good Take')`))
      await person.press('Enter')
      await person.sees('1 file will go back')
      await person.tabTo('Go back to this one')
      await person.press('Enter')
      await person.sees('Set aside')
      await person.sees('You are back at When you started Last Good Take')
      assert.equal(app.read('index.html'), good)
      assert.equal(await person.evaluate(`getComputedStyle(document.querySelector('.aside img')).filter`), 'none')
      await person.tabTo('Change your mind')
      await person.press('Enter')
      await person.sees('Go back to this one')
      await person.sees('1 file will go back')
      await person.tabTo('Go back to this one')
      await person.press('Enter')
      await person.sees('You are back at “Make it pop.”')
      assert.equal(app.read('index.html'), loud)
    }, { reduced: true })
  })

  test('stopped in the middle of going back, the page does not say that nothing changed', async (t) => {
    const many = (words) => Object.fromEntries(Array.from({ length: 800 }, (_, index) => [`src/part-${index}.css`, words]))
    const app = project({ 'index.html': good, ...many('one') })
    const run = await lastgoodtake(t, app)
    await visit(await run.url(), async (person) => {
      await person.pictures(1)
      app.prompt('Make it pop.')
      app.write({ 'index.html': loud, ...many('two') })
      await person.pictures(2)
      await quiet()
      await person.click('When you started Last Good Take')
      await person.sees('801 files will go back')
      await person.click('Go back to this one')
      await until('the first file', () => fs.existsSync(`${app.root}/src/part-0.css`) && app.read('src/part-0.css') === 'one')
      await run.stop('SIGTERM')
      await person.sees('Your files may have changed, and nothing was lost.')
      const words = await person.text()
      assert.equal(words.includes('nothing was changed'), false)
      assert.match(words, /Start it again in your terminal/)
      assert.equal(app.read('src/part-0.css'), 'one')
      assert.equal(await person.evaluate(`document.querySelector('#notes .note').innerText.includes('may have changed')`), true, 'said at the top')
    })
  })

  test('while the agent is writing the button says so, and it opens by itself', async (t) => {
    const app = project({ 'index.html': good })
    const run = await lastgoodtake(t, app)
    await visit(await run.url(), async (person) => {
      await person.sees('When you started Last Good Take')
      await person.pictures(1)
      app.prompt('Make it pop.')
      app.write({ 'index.html': loud })
      await person.sees('1 prompt ago')
      app.write({ 'other.css': 'x' })
      await person.click('When you started Last Good Take')
      await person.sees('Your agent is still working. Stop it first.')
      await person.click('Your agent is still working')
      assert.equal(app.read('index.html'), loud)
      await person.sees('Go back to this one', 12000)
    })
  })

  test('words from outside stay words, and a set-aside frame develops under the pointer', async (t) => {
    const app = project({ 'index.html': good })
    const run = await lastgoodtake(t, app)
    await visit(await run.url(), async (person) => {
      await person.sees('When you started Last Good Take')
      await person.pictures(1)
      app.prompt('Make this <b>bold</b> <img src=x onerror="document.title=1">')
      app.write({ 'index.html': loud, '<i>name<i>.css': 'x' })
      await person.sees('<b>bold</b>')
      await quiet()
      await person.click('When you started Last Good Take')
      await person.sees('<i>name<i>.css')
      assert.equal(await person.evaluate(`document.querySelectorAll('main b, main i, main img[onerror]').length`), 0)
      await person.click('Go back to this one')
      await person.sees('Set aside')
      const filter = `getComputedStyle(document.querySelector('.aside img')).filter`
      await person.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 })
      await new Promise((done) => setTimeout(done, 600))
      assert.match(await person.evaluate(filter), /invert\(1\)/)
      await person.point('<b>bold</b>')
      await new Promise((done) => setTimeout(done, 600))
      assert.equal(await person.evaluate(filter), 'none')
    })
  })

  test('another page can be photographed from the sheet, and a wrong address is explained', async (t) => {
    const app = project({ 'index.html': good, 'pricing/index.html': loud })
    const run = await lastgoodtake(t, app)
    await visit(await run.url(), async (person) => {
      await person.sees('When you started Last Good Take')
      const type = async (words) => {
        await person.evaluate(`document.getElementById('page').focus()`)
        await person.send('Input.insertText', { text: words })
        await person.press('Enter')
      }
      await type('https://example.com')
      await person.sees('Type a path on this app, such as /pricing.')
      await type('/pricing/')
      await person.sees('Changes at')
      await person.click('When you started Last Good Take')
      await person.sees('This frame shows / and your app was last photographed at /pricing/, so they are not compared.')
      app.write({ 'index.html': loud })
      await person.sees('1 file will go back to how it was')
    })
  })

  test('the film is watched first, and saved only by its own button', async (t) => {
    const app = project({ 'index.html': good })
    const run = await lastgoodtake(t, app)
    await visit(await run.url(), async (person) => {
      await until('a picture', () => person.evaluate(`Boolean(document.querySelector('.card img'))`))
      await person.click('Make a film')
      assert.equal(await person.evaluate(`document.getElementById('film-save').hidden`), true)
      await person.click('Make the film')
      await until('a film that plays', () => person.evaluate(`document.getElementById('film-video').readyState >= 2 && document.getElementById('film-video').videoWidth === 1920`))
      const saved = await person.evaluate(`fetch(document.getElementById('film-save').href).then(async (r) => [r.headers.get('content-disposition'), (await r.arrayBuffer()).byteLength > 10000])`)
      assert.deepEqual(saved, ['attachment; filename="lastgoodtake.mp4"', true])
    })
  })

  test('the words are true while files are saved, and when no picture can be taken', async (t) => {
    const state = { project: 'lamp-shop', url: null, pictures: true, page: '/', status: 'saving', progress: { done: 10, total: 4000 }, notice: null, error: 'No web page was found.', unfinished: null, cards: [], skipped: [], result: null }
    let tell
    const sheet = await serveSheet({ state: () => state, frame: () => ({ id: 1, shot: true }), shotPath: () => '/nowhere/1.webp', subscribe: (listener) => { tell = listener; return () => {} } })
    t.after(() => sheet.close())
    await visit(sheet.url, async (person) => {
      await person.sees('Saving your first frame')
      await person.sees('10 of 4,000 files')
      assert.equal(await person.evaluate(`document.body.innerText.includes('could not be saved')`), false)

      const frame = { id: 1, at: new Date().toISOString(), tree: 'a', page: '/', shot: false, full: false, state: 'nopicture', reason: null, back: null }
      const card = { promptId: 'p', prompt: 'Make it pop.', agent: 'claude', sessions: 1, at: frame.at, frames: [frame], cover: 1, now: true, aside: false, ago: 0, same: false }
      Object.assign(state, { pictures: false, error: null, cards: [card] })
      tell()
      await person.sees('No picture. The files are saved.')
      Object.assign(state, { pictures: true })
      tell()
      await person.sees('The picture follows when your dev server answers.')
      Object.assign(state, { url: 'http://localhost:1/', status: 'photographing' })
      tell()
      await person.sees('Taking the picture')
      Object.assign(frame, { shot: true, state: 'ok' })
      tell()
      await person.sees('The picture file is gone. The files are saved.')
      Object.assign(state, { behind: true, status: 'watching' })
      tell()
      await person.sees('Newer changes are not saved yet.')
      await person.click('Make it pop.')
      await until('the same beside the comparison', () => person.evaluate(`document.getElementById('about-now').innerText.includes('Newer changes are not saved yet.')`))
    })
  })

  test('it ends with the exit code of the dev server', async (t) => {
    const app = project()
    const run = await lastgoodtake(t, app, [process.execPath, '-e', 'setTimeout(() => process.exit(7), 1500)'])
    assert.equal(await run.done, 7)
  })

  test('beside another Last Good Take it still starts the dev server', async (t) => {
    const app = project()
    const first = await lastgoodtake(t, app)
    await first.url()
    const second = await lastgoodtake(t, app)
    await visit(await first.url(), (person) => person.sees('When you started Last Good Take'))
    assert.match(second.out(), /already running.*That one takes the pictures/)
    assert.match(second.out(), /Local: http/)
    assert.equal(second.child.exitCode, null)
  })

  test('without a dev server it serves a folder with index.html, or asks for an address', async (t) => {
    const app = project()
    const run = await lastgoodtake(t, app, [])
    await visit(await run.url(), (person) => person.sees('When you started Last Good Take'))
    assert.match(run.out(), /with its page at http:\/\/127/)
    assert.equal(await run.stop('SIGINT'), 0)
    const bare = await lastgoodtake(t, project({ 'readme.txt': 'hello' }), [])
    assert.equal(await bare.done, 1)
    assert.match(bare.out(), /lastgoodtake npm run dev/)
    const wrong = await lastgoodtake(t, app, ['--url', 'https://example.com', ...DEV_SERVER])
    assert.equal(await wrong.done, 1)
    assert.match(wrong.out(), /address on this computer/)
  })
})
