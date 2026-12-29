const $ = (id) => document.getElementById(id)
const MESSAGE = 'I restored the files to an earlier version. Re-read them before editing.'
const AGENTS = { claude: 'Claude Code', codex: 'Codex' }
const SHOWN = 6

let state = null
let plan = null
let planFor = null
let moving = false
let actError = null
let recheck = null

// Text from outside only ever becomes text, never HTML.
function make(tag, { words, ...attributes } = {}, ...children) {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) if (value !== null && value !== false) element.setAttribute(name, value === true ? '' : value)
  if (words) element.append(words)
  element.append(...children.filter(Boolean))
  return element
}

const setText = (element, text) => { if (element.textContent !== text) element.textContent = text }

function button(words, press, attributes = {}) {
  const element = make('button', { type: 'button', words, ...attributes })
  element.addEventListener('click', press)
  return element
}

const plural = (count, word) => `${count.toLocaleString('en')} ${word}${count === 1 ? '' : 's'}`

async function ask(name, value) {
  let response
  // Only these move files. Cut off while one runs, the page cannot know how far it came.
  const unsure = ['back', 'resolve'].includes(name) && state.status !== 'stopped'
  try {
    response = await fetch(name, value && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) })
  } catch {
    if (!unsure) throw new Error('Last Good Take has stopped. Start it again in your terminal.')
    throw Object.assign(new Error('Last Good Take stopped before it answered. Your files may have changed, and nothing was lost. Start it again in your terminal, and the new page shows where you are.'), { unsure })
  }
  const answer = await response.json()
  if (!response.ok) throw Object.assign(new Error(answer.message), answer)
  return answer
}

function time(at, second) {
  const date = new Date(at)
  const clock = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second })
  if (date.toDateString() === new Date().toDateString()) return clock
  return `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock}`
}

const allFrames = () => state.cards.flatMap((card) => card.frames)
const frameOf = (id) => allFrames().find((frame) => frame.id === id)
const cardOf = (id) => state.cards.find((card) => card.frames.some((frame) => frame.id === id))
const latest = () => allFrames().reduce((last, frame) => (frame.id > last.id ? frame : last))

// Going back saves the same files under a new number. People know them by the first one.
const known = (frame) => cardOf(frame.id).frames.find((other) => other.tree === frame.tree && other.page === frame.page)

function title(card) {
  if (card.prompt) return `“${card.prompt}”`
  return card === state.cards[0] ? 'When you started Last Good Take' : `Changes at ${time(card.at)}`
}

function when(card) {
  const at = time(card.at)
  if (card.now) return `Now, ${at}`
  if (card.aside) return `Set aside, ${state.result && cardOf(state.result.before) === card ? 'the one you left, ' : ''}${at}`
  if (!(card.ago > 0)) return at
  const since = state.cards.filter((other) => !other.aside).slice(-card.ago)
  return `${plural(card.ago, since.every((other) => other.prompt) ? 'prompt' : 'card')} ago, ${at}`
}

const isWaiting = (frame) => state.pictures && (state.url || !state.error) && !frame.shot && frame.id === latest().id && ['saving', 'photographing', 'waiting'].includes(state.status) && !frame.reason

function whyNoPicture(frame) {
  if (isWaiting(frame)) return state.url ? 'Taking the picture' : 'The picture follows when your dev server answers.'
  if (frame.state === 'broken') return `Broken. ${frame.reason}`
  return frame.reason ?? 'No picture. The files are saved.'
}

const behind = () => (state.behind ? 'Newer changes are not saved yet.' : '')

function stateWords(frame, same) {
  if (!frame.shot) return ''
  if (frame.state === 'broken') return `Broken. ${frame.reason ?? ''}`
  if (frame.state === 'moving') return 'The page was still moving.'
  return same ? 'Looks the same as the one before.' : ''
}

function fill(place, frame, { full = false, lazy = false } = {}) {
  const key = frame.shot ? `${full && frame.full ? 'full' : 'shot'}/${frame.id}` : whyNoPicture(frame)
  if (place.dataset.key === key) return
  place.dataset.key = key
  place.classList.toggle('none', !frame.shot)
  place.replaceChildren(frame.shot ? make('img', { src: key, alt: '', width: 1280, height: 800, decoding: 'async', loading: lazy && 'lazy' }) : key)
  if (frame.shot) place.firstChild.addEventListener('error', () => {
    if (place.dataset.key !== key) return
    place.classList.add('none')
    place.replaceChildren('The picture file is gone. The files are saved.')
  })
  if (full && frame.shot) place.firstChild.alt = `The page in frame ${frame.id}`
}

/* The sheet */

const shown = new Map()

function drawCard(card) {
  const key = card.frames[0].id
  if (!shown.has(key)) {
    const parts = { edge: make('span', { class: 'edge', 'aria-hidden': 'true' }), shot: make('span', { class: 'shot' }), words: make('span', { class: 'words' }), when: make('span', { class: 'when' }), state: make('span', { class: 'state' }) }
    parts.film = make('span', { class: 'film' }, parts.edge, parts.shot)
    parts.link = make('a', {}, parts.film, make('span', { class: 'text' }, parts.words, parts.when, parts.state))
    shown.set(key, { ...parts, item: make('li', { class: 'card' }, parts.link) })
  }
  const parts = shown.get(key)
  const cover = card.frames.find((frame) => frame.id === card.cover)
  parts.link.href = `#${card.cover}`
  parts.item.classList.toggle('aside', card.aside)
  if (card.now) parts.link.setAttribute('aria-current', 'true')
  else parts.link.removeAttribute('aria-current')
  setText(parts.edge, String(card.cover))
  fill(parts.shot, cover, { lazy: true })
  setText(parts.words, title(card))
  setText(parts.when, when(card))
  setText(parts.state, [stateWords(cover, card.same), card.now && behind()].filter(Boolean).join(' '))
  const circled = card.now && state.result?.kind === 'back'
  const ring = parts.film.querySelector('.ring')
  if (circled && !ring) parts.film.append($('ring').content.cloneNode(true))
  else if (!circled) ring?.remove()
  return parts.item
}

function drawCards() {
  const list = $('cards')
  const keys = new Set(state.cards.map((card) => card.frames[0].id))
  for (const [key, { item }] of shown) {
    if (keys.has(key)) continue
    item.remove()
    shown.delete(key)
  }
  // Newest first. New cards go in front, so a card that has the focus is never moved.
  let next = null
  for (const card of state.cards) {
    const item = drawCard(card)
    if (item.parentNode !== list || item.nextSibling !== next) list.insertBefore(item, next)
    next = item
  }
  document.documentElement.toggleAttribute('data-circled', openId() !== null || $('film').open || state.status === 'unfinished' || Boolean(list.querySelector('.ring')))
  $('invite').hidden = state.cards.length !== 1 || state.status === 'unfinished'
  drawEmpty()
}

function drawEmpty() {
  const empty = $('empty')
  empty.hidden = state.cards.length > 0 || state.status === 'unfinished'
  if (empty.hidden) return
  const { progress } = state
  if (!empty.firstChild) empty.append(make('h2'), make('p'), make('progress', { 'aria-label': 'Files saved' }))
  const [heading, words, bar] = empty.children
  const failed = state.error && state.status !== 'saving'
  setText(heading, failed ? 'The first frame could not be saved' : 'Saving your first frame')
  setText(words, failed ? 'Last Good Take tries again when a file changes.'
    : progress ? `${progress.done.toLocaleString('en')} of ${plural(progress.total, 'file')}. Only the first time takes this long.` : 'Your files first, then a picture of the page.')
  bar.hidden = Boolean(failed)
  if (progress) Object.assign(bar, { max: progress.total, value: progress.done })
}

function drawHeader() {
  setText($('project'), state.project)
  const words = {
    unfinished: 'Going back was interrupted',
    saving: state.cards.length ? 'Watching for changes' : 'Saving your files',
    photographing: 'Taking the picture',
    waiting: 'Waiting for your dev server',
    watching: 'Watching for changes',
    stopped: 'Stopped',
  }
  setText($('status'), words[state.status])
  document.title = `${state.project}, Last Good Take`
  const input = $('page')
  if (document.activeElement !== input && !$('page-form').classList.contains('changed')) input.value = state.page
  $('page-form').hidden = !state.pictures || !state.url || state.status === 'stopped' || state.status === 'unfinished'
  $('make-film').hidden = !state.pictures || state.status === 'stopped' || !state.cards.some((card) => card.frames.some((frame) => frame.shot))
}

function pathList(entries, limit = SHOWN) {
  const row = (entry) => make('li', { words: typeof entry === 'string' ? entry : `${entry.path}: ${entry.why}${entry.at ? `, now at ${entry.at}` : ''}` })
  const list = make('ul', {}, ...entries.slice(0, limit).map(row))
  if (entries.length <= limit) return [list]
  const rest = make('details', {}, make('summary', { words: `${plural(entries.length - limit, 'more file')}` }), make('ul', {}, ...entries.slice(limit, 500).map(row)))
  if (entries.length > 500) rest.append(make('p', { words: `And ${plural(entries.length - 500, 'more file')}.` }))
  return [list, rest]
}

const named = (entries) => entries.slice(0, 2).map((entry) => entry.path).join(entries.length === 2 ? ' and ' : ', ') + (entries.length > 2 ? ` and ${plural(entries.length - 2, 'more file')}` : '')

let drawnNotes = null
function drawNotes() {
  const { unfinished, notice, error, skipped, status } = state
  const key = JSON.stringify([unfinished, notice, error, skipped, status === 'stopped', moving && Boolean(unfinished), actError?.message])
  if (key === drawnNotes) return
  drawnNotes = key
  const notes = []
  if (status === 'stopped') notes.push(make('section', { class: 'note', role: 'alert' }, make('h2', { words: 'Last Good Take has stopped' }), make('p', { words: actError?.unsure ? actError.message : 'Your frames are kept. Start it again in your terminal, and it opens a new page.' })))
  if (unfinished) {
    const busy = { 'aria-disabled': moving && 'true' }
    notes.push(make('section', { class: 'note', role: 'alert' },
      make('h2', { words: 'Last Good Take stopped halfway through going back' }),
      make('p', { words: `Nothing was lost. Finish going back to frame ${unfinished.frame}, or put everything as it was before.` }),
      make('div', { class: 'buttons' }, button('Finish going back', () => resolve('finish'), { class: 'main', ...busy }), button('Put everything as it was', () => resolve('putback'), busy)),
      actError && make('p', { words: actError.message })))
  }
  if (error) notes.push(make('section', { class: 'note', role: 'alert' }, make('p', { words: error })))
  if (notice) notes.push(make('section', { class: 'note' }, make('p', { words: notice })))
  if (skipped.length) {
    notes.push(make('details', { class: 'note' },
      make('summary', { words: `Git tracks ${named(skipped)}, but frames do not hold ${skipped.length === 1 ? 'it' : 'them'} and going back leaves ${skipped.length === 1 ? 'it' : 'them'} alone` }), ...pathList(skipped, 50)))
  }
  $('notes').replaceChildren(...notes)
}

let drawnResult = null
function drawResult() {
  const { result } = state
  const key = JSON.stringify([result, result?.kind === 'back' && title(cardOf(result.frame))])
  if (key === drawnResult) return
  drawnResult = key
  const place = $('result')
  place.hidden = !result
  if (!result) return
  const back = result.kind === 'back'
  const left = make('div', { class: 'side' }, make('h2', { id: 'result-title', tabindex: '-1', words: back ? `You are back at ${title(cardOf(result.frame))}` : 'Everything is as it was' }))
  const right = make('div', { class: 'side' })
  if (back) {
    left.append(make('div', { class: 'buttons' },
      make('a', { class: 'button', href: `#${known(frameOf(result.before)).id}`, words: 'Change your mind' }),
      button('Close', () => ask('dismiss', {}).catch(showError))))
    if (result.dependencies) right.append(make('p', { words: 'Dependencies changed, run ' }, make('strong', { words: 'npm install' }), '.'))
    const copy = button('Copy for your agent', async () => {
      try {
        await navigator.clipboard.writeText(MESSAGE)
        setText(copy, 'Copied')
      } catch {
        getSelection().selectAllChildren(quote)
        setText(copy, 'Selected, now copy it')
      }
    })
    const quote = make('q', { words: MESSAGE })
    right.append(make('div', { class: 'message' }, quote, copy))
    const looks = { pending: 'Taking a new picture to compare.', same: `The page looks as it did in frame ${result.frame}.`, different: `Your files are back, but the page does not look as it did in frame ${result.frame}. Something outside your files may have changed, such as a database.` }
    if (result.looks) right.append(make('p', { words: looks[result.looks] }))
  } else left.append(button('Close', () => ask('dismiss', {}).catch(showError)))
  if (result.leftAlone.length) {
    right.append(make('details', {}, make('summary', { words: `${plural(result.leftAlone.length, 'path')} left alone` }), ...pathList(result.leftAlone, 50)))
  }
  place.replaceChildren(left, right)
}

/* One card */

function openId() {
  const id = Number(location.hash.slice(1))
  return Number.isInteger(id) && id > 0 && state && frameOf(id) ? id : null
}

function drawOne() {
  const id = openId()
  $('one').hidden = id === null
  $('sheet').hidden = id !== null
  if (id === null) return
  const [frame, card, now] = [frameOf(id), cardOf(id), latest()]
  const samePage = !frame.shot || !now.shot || frame.page === now.page
  const alone = frame.tree === now.tree || !samePage
  $('one').classList.toggle('alone', alone)
  $('one').classList.toggle('same-files', frame.tree === now.tree)
  setText($('one-title'), title(card))
  $('one-title').classList.toggle('long', title(card).length > 90)
  setText($('then-number'), String(known(frame).id))
  setText($('now-number'), String(known(now).id))
  fill($('then-picture'), frame, { full: true })
  fill($('now-picture'), now, { full: true })
  const agents = card.agent?.split(' and ').map((name) => AGENTS[name] ?? name).join(' and ')
  const who = card.sessions > 1 ? `. ${plural(card.sessions, 'session')} were working during this prompt: ${agents}` : ''
  setText($('one-when'), `${known(frame) === known(frameOf(card.cover)) ? when(card) : `Another frame of this ${card.prompt ? 'prompt' : 'card'}, ${time(frame.at, '2-digit')}`}${who}`)
  setText($('one-state'), [
    stateWords(frame, card.same && card.cover === id),
    samePage ? '' : `This frame shows ${frame.page} and your app was last photographed at ${now.page}, so they are not compared.`,
  ].filter(Boolean).join(' '))
  setText($('now-words'), title(cardOf(now.id)))
  setText($('now-behind'), behind())
  const order = state.cards.indexOf(card)
  for (const [name, index] of [['older', order - 1], ['newer', order + 1]]) {
    $(name).setAttribute('aria-disabled', String(!state.cards[index]))
    $(name).dataset.to = state.cards[index]?.cover ?? ''
  }
  drawBetween(card, id)
  drawAct(frame, now)
}

let drawnBetween = null
function drawBetween(card, id) {
  const key = JSON.stringify([card.frames, id])
  if (key === drawnBetween) return
  drawnBetween = key
  const distinct = card.frames.filter((frame) => known(frame) === frame)
  $('between').hidden = distinct.length < 2
  setText($('between-title'), card.prompt ? 'Every frame of this prompt' : 'Every frame of this card')
  const focused = $('between').contains(document.activeElement)
  $('between-frames').replaceChildren(...distinct.toReversed().map((frame) => {
    const shot = make('span', { class: 'shot' })
    fill(shot, frame)
    const words = frame.state === 'broken' ? 'Broken' : ''
    return make('li', {}, make('a', { href: `#${frame.id}`, 'aria-current': frame === known(frameOf(id)) && 'true' },
      make('span', { class: 'film' }, make('span', { class: 'edge', words: String(frame.id) }), shot),
      make('p', { words: [time(frame.at, '2-digit'), words].filter(Boolean).join('. ') })))
  }))
  if (focused) $('between-frames').querySelector('[aria-current]')?.focus()
}

function drawAct(frame, now) {
  const press = $('go-back')
  const ready = plan && planFor === frame.id
  const already = ready && !plan.refused && !plan.write.length && !plan.remove.length
  const busy = ready && plan.refused?.code === 'busy'
  const refused = ready && plan.refused
  press.hidden = already || (!ready && frame.tree === now.tree)
  press.setAttribute('aria-disabled', String(moving || !ready || Boolean(refused)))
  setText(press, moving ? 'Going back' : busy ? plan.refused.message : 'Go back to this one')
  setText($('act-words'), already ? 'Your files are like this now.'
    : !ready ? 'Checking which files will change.'
    : busy ? 'You can go back once your files have been quiet for 5 seconds.'
    : refused ? plan.refused.message
    : 'Where you are now is saved as a frame first, so you can return to it.')
  const key = JSON.stringify([ready && plan.digest, ready && plan.refused, actError?.message, frame.id])
  if ($('changes').dataset.key === key) return
  $('changes').dataset.key = key
  $('act-error').replaceChildren(...(actError ? [make('p', { words: actError.message }), ...(actError.leftAlone?.length ? pathList(actError.leftAlone) : [])] : []))
  const parts = []
  const group = (heading, entries, limit) => { if (entries.length) parts.push(make('div', {}, make('h3', { words: heading }), ...pathList(entries, limit))) }
  if (ready && !already && refused?.code !== 'unfinished') {
    for (const note of plan.notes) parts.push(make('p', { words: note }))
    if (plan.dependencies) parts.push(make('p', { words: 'Dependencies change too, so run npm install afterwards.' }))
    group(`${plural(plan.write.length, 'file')} will go back to how ${plan.write.length === 1 ? 'it was' : 'they were'}`, plan.write)
    group(`${plural(plan.remove.length, 'file')} will leave the folder, kept in the recovery folder`, plan.remove)
    if (plan.leftAlone.length) parts.push(make('details', {}, make('summary', { words: `${plural(plan.leftAlone.length, 'path')} left alone` }), ...pathList(plan.leftAlone, 50)))
  }
  $('changes').replaceChildren(...parts)
}

let checking = 0
async function check() {
  clearTimeout(recheck)
  const id = openId()
  if (id === null || moving || actError?.unsure) return
  const turn = ++checking
  try {
    const answer = await ask(`plan/${id}`)
    if (turn !== checking) return
    plan = answer
    planFor = id
    if (plan.refused?.code === 'busy') recheck = setTimeout(check, 1200)
  } catch (error) {
    if (turn !== checking) return
    actError = error
  }
  drawOne()
}

async function goBack() {
  const id = openId()
  if ($('go-back').getAttribute('aria-disabled') === 'true') return
  moving = true
  actError = null
  drawOne()
  try {
    await ask('back', { id, digest: plan.digest })
    announce(`You are back at ${title(cardOf(id))}`)
    history.replaceState(null, '', location.pathname)
    landOnResult = true
  } catch (error) {
    actError = error
  }
  moving = false
  plan = null
  draw()
  check()
}

async function resolve(choice) {
  if (moving) return
  moving = true
  actError = null
  draw()
  try {
    await ask('resolve', { choice })
    landOnResult = true
  } catch (error) {
    actError = error
  }
  moving = false
  draw()
}

/* The film */

async function makeFilm() {
  if ($('film-make').getAttribute('aria-disabled') === 'true') return
  $('film-make').setAttribute('aria-disabled', 'true')
  setText($('film-make'), 'Making the film')
  setText($('film-error'), '')
  $('film-save').hidden = $('film-video').hidden = true
  try {
    await ask('film', { prompts: $('film-prompts').checked })
    $('film-video').src = `film.mp4?${Date.now()}`
    $('film-save').href = 'film.mp4?save'
    $('film-save').hidden = $('film-video').hidden = false
  } catch (error) {
    setText($('film-error'), error.message)
  }
  $('film-make').setAttribute('aria-disabled', 'false')
  const made = !$('film-save').hidden
  setText($('film-make'), made ? 'Make it again' : 'Make the film')
  $('film-make').classList.toggle('main', !made)
}

/* Everything together */

let landOnResult = false
let scrolled = 0

const announce = (words) => { $('announce').textContent = words }
const showError = (error) => { state.error = error.message; draw() }

function draw() {
  drawHeader()
  drawNotes()
  drawOne()
  drawResult()
  drawCards()
  // The answer to the press can come before or after the news that carries the result.
  if (landOnResult && state.result && openId() === null) {
    landOnResult = false
    scrollTo(0, 0)
    $('result-title').focus()
  }
}

let lastOpen = null
function moveTo() {
  const id = openId()
  if (id !== null && lastOpen === null) scrolled = scrollY
  actError = null
  if (id !== lastOpen) plan = null
  draw()
  if (id !== null) {
    if (lastOpen === null || cardOf(lastOpen) !== cardOf(id)) {
      scrollTo(0, 0)
      $('window').scrollTop = 0
      $('one-title').focus({ preventScroll: true })
    }
    check()
  } else if (lastOpen !== null) {
    scrollTo(0, scrolled)
    shown.get(cardOf(lastOpen)?.frames[0].id)?.link.focus({ preventScroll: true })
  }
  lastOpen = id
}

const news = new EventSource('events')
news.addEventListener('message', ({ data }) => {
  const before = state
  state = JSON.parse(data)
  if (before && state.cards.length > before.cards.length) announce(`New card: ${title(state.cards.at(-1))}`)
  if (!before) return moveTo()
  draw()
  if (openId() !== null && before.cards.length && latest().id !== before.cards.flatMap((card) => card.frames).reduce((last, frame) => Math.max(last, frame.id), 0)) check()
})
// A page that is closed by its server never comes back at this address.
news.addEventListener('error', () => {
  if (state) Object.assign(state, { status: 'stopped' })
  else state = { project: '', page: '', status: 'stopped', pictures: false, cards: [], skipped: [], notice: null, error: null, unfinished: null, result: null }
  draw()
})

addEventListener('hashchange', moveTo)
$('go-back').addEventListener('click', goBack)
for (const name of ['older', 'newer']) $(name).addEventListener('click', () => { if ($(name).dataset.to) location.replace(`#${$(name).dataset.to}`) })
$('which').addEventListener('change', ({ target }) => { $('one').dataset.which = target.value })

$('page').addEventListener('focus', () => $('page').select())
$('page').addEventListener('input', () => {
  $('page-form').classList.toggle('changed', $('page').value !== state.page)
  setText($('page-error'), '')
})
$('page-form').addEventListener('submit', async (event) => {
  event.preventDefault()
  try {
    await ask('page', { page: $('page').value.trim() })
    $('page-form').classList.remove('changed')
    setText($('page-error'), '')
    announce('Photographing the page')
  } catch (error) {
    setText($('page-error'), error.message)
    $('page').select()
  }
})

$('make-film').addEventListener('click', () => { $('film').showModal(); draw() })
$('film-make').addEventListener('click', makeFilm)
$('film-close').addEventListener('click', () => $('film').close())
$('film').addEventListener('close', () => { $('film-video').pause(); draw() })

const columns = () => getComputedStyle($('cards')).gridTemplateColumns.split(' ').length

addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.target.matches('input') || $('film').open || !state) return
  if (openId() !== null) {
    if (event.key === 'Escape') location.hash = ''
    else if (event.key === 'ArrowRight') $('older').click()
    else if (event.key === 'ArrowLeft') $('newer').click()
    return
  }
  const links = [...$('cards').querySelectorAll('a')]
  const at = links.indexOf(document.activeElement)
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns(), ArrowUp: -columns(), Home: -Infinity, End: Infinity }[event.key]
  if (step === undefined || !links.length || (at < 0 && !['ArrowRight', 'ArrowDown'].includes(event.key))) return
  const to = at < 0 ? 0 : Math.min(Math.max(at + step, 0), links.length - 1)
  event.preventDefault()
  links[to].focus()
})
