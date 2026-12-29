const root = document.documentElement
const $ = (selector) => document.querySelector(selector)
const buttons = [...document.querySelectorAll('#takes button')]
const prompts = buttons.map((button) => button.querySelector('.words').textContent)
const alts = buttons.map((button) => button.querySelector('img').alt)
const COUNTS = ['', 'one prompt', 'two prompts', 'three prompts', 'four prompts', 'five prompts', 'six prompts']
const FIRST = 1
const BAD = 4
const LAST = buttons.length
const PATIENCE = 5000

let stage
let shot = BAD
let at = BAD
let resting = BAD
let left = BAD
let move = 0
let opening = false

function write() {
  $('h1').innerHTML = at === FIRST ? 'There it is.' : `It looked better <span id="count">${COUNTS[at - FIRST]} ago.</span>`
  $('#prompt q').textContent = prompts[at - 1]
  $('#go-back').textContent = at === FIRST ? 'Put the bad one back' : 'Go back'
  $('#go-back').classList.toggle('main', at !== FIRST)
  $('#get').hidden = at !== FIRST
  const next = $('#next-prompt')
  next.hidden = at === FIRST
  next.setAttribute('aria-disabled', shot === LAST)
  next.innerHTML = shot === LAST ? 'That was the last prompt. Promise.' : `Send <q>${prompts[shot]}</q>`
}

function mark() {
  buttons.forEach((button, index) => {
    button.setAttribute('aria-current', index + 1 === at)
    button.parentElement.hidden = index >= shot
  })
}

function rest() {
  resting = at
  write()
  $('#status').textContent = `Frame ${at}. The prompt was: ${prompts[at - 1]} ${alts[at - 1]}`
  root.dataset.film = 'still'
}

async function go(take) {
  const mine = ++move
  const back = take === FIRST && resting !== FIRST
  opening = false
  if (at !== FIRST) left = at
  at = take
  shot = Math.max(shot, take)
  root.dataset.film = 'running'
  root.toggleAttribute('data-keeper', take === FIRST)
  mark()
  if (!stage) return
  await stage.show(take, { back, shot })
  if (mine === move) rest()
}

function stills() {
  const image = $('#gate img')
  return {
    show(take) {
      image.src = `take-${take}.webp`
      image.alt = alts[take - 1]
    },
  }
}

$('#go-back').addEventListener('click', () => {
  const take = resting === FIRST ? left : FIRST
  if (take !== at || opening) go(take)
})
$('#next-prompt').addEventListener('click', () => {
  if (shot === LAST || (at !== resting && !opening)) return
  $('#prompt q').textContent = prompts[shot]
  go(shot + 1)
})
$('#takes').addEventListener('click', (event) => {
  const button = event.target.closest('button')
  if (button) go(Number(button.dataset.take))
})
$('#takes').addEventListener('keydown', (event) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
  const take = at + step
  if (!step || take < FIRST || take > shot) return
  event.preventDefault()
  go(take)
  buttons[take - 1].focus()
})
$('#takes').addEventListener('focusin', (event) => stage?.look?.(Number(event.target.dataset.take)))
$('#takes').addEventListener('focusout', () => stage?.look?.(0))

for (const button of document.querySelectorAll('.copy')) {
  button.hidden = false
  button.addEventListener('click', async () => {
    const code = document.getElementById(button.dataset.copy)
    try {
      await navigator.clipboard.writeText(code.textContent)
      button.textContent = 'Copied'
    } catch {
      getSelection().selectAllChildren(code)
      button.textContent = 'Selected'
    }
    setTimeout(() => { button.textContent = 'Copy' }, 2000)
  })
}

function useStills() {
  stage?.close?.()
  stage = stills()
  opening = false
  root.dataset.stage = 'stills'
  root.removeAttribute('data-live')
  stage.show(at)
  mark()
  rest()
}

const pause = (time) => new Promise((resolve) => setTimeout(resolve, time))

/* Three takes are already on the strip. The film runs past them from the good one, and the fourth is taken while people watch. */
async function open(film) {
  for (const take of [BAD - 1, BAD]) {
    await film.show(take, { shot: BAD - 1 })
    if (take < BAD) await pause(350)
    if (!opening) return
  }
  opening = false
  rest()
}

async function useFilm() {
  opening = true
  root.dataset.film = 'running'
  mark()
  const { openFilm } = await import(new URL('film.js', document.baseURI))
  const film = await openFilm({
    holder: $('#stage'),
    gate: $('#gate'),
    prompts,
    onPick: go,
    onDrag() { opening = false; move++; root.dataset.film = 'running' },
    onLost: useStills,
  })
  if (stage) return film.close()
  stage = film
  root.dataset.stage = 'film'
  if (!opening) return go(at)
  await pause(500)
  if (opening) await open(film)
}

const calm = matchMedia('(prefers-reduced-motion: reduce)')
calm.addEventListener('change', () => { if (calm.matches) useStills() })

function hasWebGL() {
  const context = document.createElement('canvas').getContext('webgl2')
  context?.getExtension('WEBGL_lose_context')?.loseContext()
  return Boolean(context)
}

if (calm.matches || !hasWebGL()) useStills()
else {
  useFilm().catch(useStills)
  setTimeout(() => { if (!stage) useStills() }, PATIENCE)
}
