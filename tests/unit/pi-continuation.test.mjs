import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createContinuation } from '@mofang/runtime/adapters/pi-rpc/pi-continuation'

test('first length stop continues with a tail anchor, then stop settles the joined text', () => {
  let clock = 1000
  const state = createContinuation({ maxAttempts: 2, budgetMs: 30_000, now: () => clock })
  const first = state.observe({ reason: 'length', text: '前半段内容ABCDEFGH' })
  assert.equal(first.action, 'continue')
  assert.match(first.prompt, /不要重复已输出内容/)
  assert.match(first.prompt, /不要重新调用工具/)
  assert.match(first.prompt, /前半段内容ABCDEFGH/)
  assert.equal(first.accumulated, '前半段内容ABCDEFGH')
  clock += 500
  const second = state.observe({ reason: 'stop', text: '后半段内容' })
  assert.equal(second.action, 'settle')
  assert.equal(second.accumulated, '前半段内容ABCDEFGH后半段内容')
  assert.equal(state.attempts, 1)
})

test('continuation stops after maxAttempts length stops and strips repeated prefixes', () => {
  let clock = 0
  const state = createContinuation({ maxAttempts: 2, budgetMs: 30_000, now: () => clock })
  const first = state.observe({ reason: 'length', text: '第一段足够长的重复锚点内容' })
  assert.equal(first.action, 'continue')
  const repeated = state.observe({ reason: 'length', text: '第一段足够长的重复锚点内容追加第二段' })
  assert.equal(repeated.action, 'continue')
  assert.equal(repeated.accumulated, '第一段足够长的重复锚点内容追加第二段')
  const exhausted = state.observe({ reason: 'length', text: '第三段' })
  assert.equal(exhausted.action, 'settle')
  assert.equal(exhausted.accumulated, '第一段足够长的重复锚点内容追加第二段第三段')
  assert.equal(state.attempts, 2)
})

test('continuation settles on error or exhausted time budget', () => {
  let clock = 0
  const errorState = createContinuation({ maxAttempts: 2, budgetMs: 30_000, now: () => clock })
  assert.equal(errorState.observe({ reason: 'error', text: 'partial' }).action, 'settle')
  const timed = createContinuation({ maxAttempts: 2, budgetMs: 100, now: () => clock })
  assert.equal(timed.observe({ reason: 'length', text: 'partial' }).action, 'continue')
  clock = 100
  assert.equal(timed.observe({ reason: 'length', text: 'more' }).action, 'settle')
})
