import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardsOf } from '../src/cards.js'
import { edit } from '../src/film/edit.js'

const frame = (id, tree, page, promptId) => ({
  id, tree, page, promptId, prompt: promptId, agent: null, sessions: 0, at: new Date(id * 3_600_000).toISOString(), shot: true, state: 'ok', back: null,
})

test('another page of the same files is in the film as it is on the contact sheet', () => {
  for (const frames of [
    [frame(1, 'a', '/', 'p1'), frame(2, 'b', '/', 'p2'), frame(3, 'b', '/pricing', 'p2')],
    [frame(1, 'a', '/', null), frame(2, 'a', '/pricing', null)],
  ]) {
    assert.deepEqual(edit(frames, { fps: 30 }).roll.map((card) => card.picture), cardsOf(frames).map((card) => card.cover))
  }
})
