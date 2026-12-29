const PATIENT = 3
// So many visits in a row that ended in changed files are the app's own doing. More would only fill the disk.
const LIMIT = 8
// Changes this soon after a visit can come from the app, also when there are several. Later ones are somebody else's.
// A person who changes a file in this time is taken for the app too: the files are saved, the picture waits for the next change.
const ECHO = 10_000
const LONGEST_WAIT = 10 * 60_000
// A dev server that did not answer may be there any moment, and asking it costs little.
const LONGEST_WAIT_FOR_SERVER = 30_000

/**
 * When the page may be visited again. Every visit costs a frame if the page writes into the project, so it waits
 * longer after each such visit, and stops after a few. Whoever else changes files, or asks for a picture, resets it.
 */
export function openRetry({ quiet, again }) {
  // Visits in a row after which files had changed, and visits in a row that nothing answered.
  let changed = 0
  let missed = 0
  let began = Infinity
  let ended = 0
  let counted = true
  // A second change after one visit is more likely an agent at work, so the page is not blamed for it.
  let busy = false
  let timer = null
  let calm = null

  const after = (count, longest) => (count ? Math.min(quiet * 2 ** (count - 1), longest) : 0)

  function stop() {
    clearTimeout(timer)
    clearTimeout(calm)
    timer = calm = null
  }

  function later() {
    stop()
    if (changed >= LIMIT) return
    timer = setTimeout(() => {
      timer = null
      again()
    }, Math.max(after(changed, LONGEST_WAIT), after(missed, LONGEST_WAIT_FOR_SERVER)))
  }

  function reset() {
    stop()
    changed = missed = 0
  }

  function count() {
    clearTimeout(calm)
    if (!counted) changed += 1
    counted = true
  }

  return {
    stop,
    reset,
    get holds() { return changed >= LIMIT || (timer !== null && changed >= PATIENT) },
    get notice() { return changed >= LIMIT ? 'stopped' : changed > PATIENT && timer && !busy ? 'waits' : null },
    visit() {
      stop()
      began = Date.now()
    },
    visited() {
      began = Infinity
      ended = Date.now()
      counted = busy = false
    },
    // Files changed during the visit. True if it is worth another look at once.
    spoiled({ lookAgain }) {
      missed = 0
      count()
      if (lookAgain && changed < PATIENT) return true
      later()
      return false
    },
    unanswered() {
      counted = true
      missed += 1
      later()
    },
    kept() {
      missed = 0
      if (!changed) return
      calm = setTimeout(() => {
        reset()
        again()
      }, ECHO)
    },
    // New files, last written at `at`. What was written during a visit is told by `spoiled`.
    filesChanged(at) {
      if (at <= ended || at >= began) return
      if (at > ended + ECHO) return reset()
      if (counted) busy = true
      else {
        count()
        if (changed >= PATIENT) later()
      }
    },
  }
}
