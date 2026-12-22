import assert from 'node:assert/strict'
import { test } from 'node:test'
import { followBottomThresholdPx, isFollowWrite, isNearBottom, nextFollowState } from '@mofang/react-app/features/task-detail/follow-output'

const metrics = (scrollTop, scrollHeight, clientHeight) => ({ scrollTop, scrollHeight, clientHeight })

test('isNearBottom uses the 48px threshold against the remaining scroll distance', () => {
  assert.equal(followBottomThresholdPx, 48)
  assert.equal(isNearBottom(metrics(952, 1000, 100)), true)
  assert.equal(isNearBottom(metrics(900, 1000, 100)), true)
  assert.equal(isNearBottom(metrics(851, 1000, 100)), false)
  assert.equal(isNearBottom(metrics(870, 1000, 100), 20), false)
})

test('content growth at the bottom keeps following, and user scroll-up pauses it', () => {
  assert.equal(nextFollowState('following', metrics(900, 1000, 100)), 'following')
  assert.equal(nextFollowState('following', metrics(700, 1000, 100)), 'paused')
  assert.equal(nextFollowState('following', metrics(900, 1400, 100)), 'paused')
})

test('returning to the bottom or jumping to latest restores following', () => {
  assert.equal(nextFollowState('paused', metrics(1300, 1400, 100)), 'following')
  assert.equal(nextFollowState('paused', metrics(1200, 1400, 100)), 'paused')
  // Hysteresis keeps a paused state from flickering back on at the pause threshold itself.
  assert.equal(nextFollowState('paused', metrics(870, 1000, 100)), 'paused')
  assert.equal(nextFollowState('following', metrics(870, 1000, 100)), 'following')
  assert.equal(nextFollowState('paused', metrics(876, 1000, 100)), 'following')
})

test('a follow write echo is recognized by its landed scrollTop baseline', () => {
  assert.equal(isFollowWrite(6116.2, 6116.2), true)
  assert.equal(isFollowWrite(6116, 6116.2), true)
  assert.equal(isFollowWrite(6116.2, null), false)
  // A user scroll-up moves well past the baseline and must be handled as an intent change.
  assert.equal(isFollowWrite(5800, 6116.2), false)
})
