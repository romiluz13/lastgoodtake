// Without a prompt to go by, changes this close together are taken for one piece of work.
const TOGETHER = 60_000
// An app that rewrites a file by itself would fill the disk. After this many frames in a row with the same few files
// changed, each one waits twice as long as the one before.
export const FREE = 8
const FIRST_WAIT = 2000
const LONGEST_WAIT = 120_000

/** How long the next frame waits after `count` such frames in a row, in milliseconds. */
export const waitAfter = (count) => (count < FREE ? 0 : Math.min(FIRST_WAIT * 2 ** (count - FREE), LONGEST_WAIT))

/** The frames that lead to the files as they are now. What was left behind by going back is not among them. */
function pathToNow(frames) {
  const path = new Set()
  let index = frames.length - 1
  while (index >= 0) {
    const frame = frames[index]
    path.add(frame.id)
    index = frame.back === null ? index - 1 : frames.findIndex((entry) => entry.id === frame.back)
  }
  return path
}

const isBefore = (frame, next) => next !== undefined && next.back !== null && frame.promptId === null

// Its last frame that is not broken. When going back brought the same files again, the frame people know keeps its place.
function coverOf(frames) {
  const good = (frame) => frame.shot && frame.state !== 'broken'
  const last = frames.findLast(good) ?? frames.findLast((frame) => frame.shot) ?? frames.at(-1)
  const first = frames.find((frame) => frame.tree === last.tree && frame.page === last.page && good(frame) === good(last))
  return (last.shot && !first.shot ? last : first).id
}

/**
 * The cards of a project, oldest first. Going back takes no card of its own: its frame joins the card that was
 * chosen, and its before frame joins the card that was left.
 */
export function cardsOf(frames) {
  const cards = []
  const cardOf = new Map()
  let sinceBack = new Map()
  let current = null
  let previous = null

  frames.forEach((frame, index) => {
    const alone = frame.promptId === null
    const unchanged = current && alone && frame.tree === previous.tree && frame.page === previous.page
    const goesOn = unchanged || (current && alone && current.promptId === null && cards.indexOf(current) > 0
      && previous.back === null && Date.parse(frame.at) - Date.parse(previous.at) < TOGETHER + waitAfter(current.frames.length))
    if (frame.back !== null) {
      current = cardOf.get(frame.back)
      sinceBack = new Map()
    } else if (!(current && isBefore(frame, frames[index + 1])) && !goesOn) {
      current = sinceBack.get(frame.promptId)
      if (alone || !current) {
        const { promptId, prompt, agent, sessions, at } = frame
        current = { promptId, prompt, agent, sessions, at, frames: [] }
        cards.push(current)
        if (!alone) sinceBack.set(promptId, current)
      }
    }
    current.frames.push(frame)
    cardOf.set(frame.id, current)
    previous = frame
  })

  const path = pathToNow(frames)
  const kept = cards.filter((card) => card.frames.some((frame) => path.has(frame.id)))
  const nowAt = kept.indexOf(current)
  return cards.map((card) => {
    const place = kept.indexOf(card)
    return { ...card, cover: coverOf(card.frames), now: card === current, aside: place < 0, ago: place < 0 ? null : nowAt - place }
  })
}
