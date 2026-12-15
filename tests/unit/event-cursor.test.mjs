import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeReplayFloor, planReplay } from '../../packages/platform-core/dist/index.js'

test('replay floor clamps to the retained session window', () => {
  assert.equal(normalizeReplayFloor(1, 5), 1)
  assert.equal(normalizeReplayFloor(0, 5), 1)
  assert.equal(normalizeReplayFloor(9, 5), 6)
  assert.equal(normalizeReplayFloor(Number.NaN, 5), 1)
})

test('replay planning distinguishes recoverable retention gaps from unknown cursors', () => {
  assert.deepEqual(planReplay({ replayFloor: 1, highWatermark: 5, hasCursor: false, cursorFound: false }),
    { startAfter: 0, leading: [] })
  assert.deepEqual(planReplay({ replayFloor: 4, highWatermark: 10, hasCursor: false, cursorFound: false }), {
    startAfter: 3,
    leading: [{ from: 1, to: 3, reason: '早期事件已超出保留窗口，已返回任务快照与保留期内事件。' }],
  })
  assert.deepEqual(planReplay({
    replayFloor: 4, highWatermark: 10, hasCursor: true, cursorSequence: 2, cursorFound: true,
  }), {
    startAfter: 3,
    leading: [{ from: 3, to: 3, reason: '早期事件已超出保留窗口，已返回任务快照与保留期内事件。' }],
  })
  assert.deepEqual(planReplay({
    replayFloor: 4, highWatermark: 10, hasCursor: true, cursorSequence: 3, cursorFound: true,
  }), { startAfter: 3, leading: [] })
  for (const input of [
    { replayFloor: 4, highWatermark: 10, hasCursor: true, cursorFound: false },
    { replayFloor: 4, highWatermark: 10, hasCursor: true, cursorSequence: 11, cursorFound: true },
  ]) {
    const plan = planReplay(input)
    assert.equal(plan.startAfter, 10)
    assert.equal(plan.leading.length, 0)
    assert.equal(plan.unrecoverable?.from, 1)
    assert.equal(plan.unrecoverable?.to, 10)
  }
})
