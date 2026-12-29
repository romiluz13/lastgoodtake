// The cutting room: which pictures are on the roll, and how the strip moves past them.
import { cardsOf } from '../cards.js'

const LIMIT = 30
// More than this many cards in 30 s and none is on screen long enough to be seen.
const MOST_CARDS = 40
const MOST_GOING_BACKS = 6
const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

const lookedBetter = (count) => {
  if (!count) return 'It looked better before.'
  return `It looked better ${NUMBERS[count - 1] ?? count} ${count === 1 ? 'prompt' : 'prompts'} ago.`
}

// The prompts made after a frame and before the going back to it.
const promptsSince = (frames, target, back) =>
  new Set(
    frames
      .filter((frame) => frame.id > target.id && frame.id < back.id && frame.promptId !== null && frame.promptId !== target.promptId)
      .map((frame) => frame.promptId),
  ).size

const samePicture = (one, two) => one.tree === two.tree && one.page === two.page

// One entry per card with a picture, in order, and each visit of the gate, going back included.
function assemble(frames) {
  const cardOf = new Map(cardsOf(frames).flatMap((card) => card.frames.map((frame) => [frame.id, card])))
  const byId = new Map(frames.map((frame) => [frame.id, frame]))
  const returnedTo = new Set(frames.map((frame) => frame.back))
  // A frame that was never photographed is shown by the picture taken on coming back to it.
  const lent = new Map(frames.filter((frame) => frame.back !== null && frame.shot).map((frame) => [frame.back, frame.id]))
  const prompts = new Map()
  const roll = []
  const visits = []
  const cardAt = new Map()
  let gate = -1
  for (const frame of frames) {
    if (frame.back !== null) {
      const target = cardAt.get(frame.back) ?? -1
      cardAt.set(frame.id, target < 0 ? gate : target)
      if (target >= 0 && target !== gate) {
        visits.push({ index: target, back: true, line: lookedBetter(promptsSince(frames, byId.get(frame.back), frame)) })
        gate = target
      }
      continue
    }
    if (frame.promptId !== null && !prompts.has(frame.promptId)) prompts.set(frame.promptId, prompts.size + 1)
    const picture = frame.shot ? frame.id : lent.get(frame.id)
    if (picture !== undefined) {
      const broken = frame.state === 'broken'
      const shown = { id: frame.id, picture, tree: frame.tree, page: frame.page, broken }
      let card = roll.findLast((entry) => entry.card === cardOf.get(frame.id)) ?? null
      // A picture that was gone back to stays on the roll, even when its card moved on.
      if (card && !samePicture(card, frame) && (returnedTo.has(card.id) || returnedTo.has(frame.id))) card = null
      if (card) {
        // A card shows its last frame that is not broken.
        if (!samePicture(card, frame) && (!broken || card.broken)) Object.assign(card, shown)
      } else if (gate < 0 || !samePicture(roll[gate], frame)) {
        roll.push({ ...shown, card: cardOf.get(frame.id), prompt: frame.prompt, number: prompts.get(frame.promptId) ?? null })
        gate = roll.length - 1
        visits.push({ index: gate })
      }
    }
    cardAt.set(frame.id, gate)
  }
  return { roll, visits, prompts: prompts.size }
}

// Drops cards from the middle, never the ends of the film or of a going back.
function shorten({ roll, visits }) {
  const goingBacks = visits.filter((visit) => visit.back).slice(-MOST_GOING_BACKS)
  const kept = new Set([0, roll.length - 1])
  for (const [number, visit] of visits.entries()) {
    if (goingBacks.includes(visit)) kept.add(visits[number - 1].index).add(visit.index)
  }
  const others = roll.map((card, index) => index).filter((index) => !kept.has(index))
  const room = Math.max(0, Math.min(others.length, MOST_CARDS - kept.size))
  for (let pick = 0; pick < room; pick++) kept.add(others[Math.floor(((pick + 0.5) * others.length) / room)])
  const place = new Map([...kept].sort((a, b) => a - b).map((index, position) => [index, position]))
  return {
    roll: [...place.keys()].map((index) => roll[index]),
    visits: visits
      .filter((visit) => (visit.back ? goingBacks.includes(visit) : kept.has(visit.index)))
      .map((visit) => ({ ...visit, index: place.get(visit.index) })),
  }
}

export function edit(frames, { fps }) {
  const all = assemble(frames)
  if (!all.roll.length) return { roll: [], steps: [], prompts: 0 }
  const { roll, visits } = shorten(all)
  const steps = []
  let at = 0
  for (const [number, { index, back, line }] of visits.entries()) {
    const distance = Math.abs(index - at)
    if (number === 0) {
      steps.push({ kind: 'hold', from: index, to: index, seconds: 1.3 })
    } else if (back && index < at) {
      steps.push({ kind: 'pause', from: at, to: at, seconds: 1.6, line })
      // Long enough that the pages passing the gate do not flicker.
      steps.push({ kind: 'back', from: at, to: index, seconds: Math.min(3, Math.max(0.7 + 0.2 * distance, 0.27 * distance)) })
      steps.push({ kind: 'hold', from: index, to: index, seconds: 0.5, went: true })
    } else {
      // Going back to a before frame lands on a later card, and the strip simply winds on to it.
      steps.push({ kind: 'forward', from: at, to: index, seconds: Math.min(1.2, 0.3 + 0.15 * distance) })
      steps.push({ kind: 'hold', from: index, to: index, seconds: 1.15 })
    }
    at = index
  }
  const went = steps.at(-1).went === true
  steps.push({ kind: 'circle', from: at, to: at, seconds: 0.7, went })
  steps.push({ kind: 'end', from: at, to: at, seconds: 2.2, went })

  const total = steps.reduce((sum, step) => sum + step.seconds, 0)
  const scale = Math.min(1, LIMIT / total)
  // Whole video frames, counted from the start, so rounding never adds up past the limit.
  let time = 0
  let drawn = 0
  for (const step of steps) {
    time += step.seconds * scale
    const until = Math.min(LIMIT * fps, Math.floor(time * fps))
    step.videoFrames = Math.max(0, until - drawn)
    drawn += step.videoFrames
    delete step.seconds
  }
  return { roll, steps, prompts: all.prompts }
}
