// Dispatch wakeup coalescer: signal merging, in-flight replay, error isolation and disposal.
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers'
import { test } from 'node:test'
import { createDispatchWakeup } from '@mofang/platform-host/lifecycle/dispatch-wakeup'

const flush = () => new Promise(resolve => setImmediate(resolve))

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

test('coalesces synchronous and same-turn wakes into one run', async () => {
  let calls = 0
  const wakeup = createDispatchWakeup(error => { throw error })
  wakeup.bind(() => { calls += 1 })
  wakeup.wake()
  wakeup.wake()
  wakeup.wake()
  await flush()
  assert.equal(calls, 1)
  wakeup.dispose()
})

test('replays a single wake that arrives while the runner is active', async () => {
  const gate = deferred()
  let calls = 0
  const wakeup = createDispatchWakeup(error => { throw error })
  wakeup.bind(async () => {
    calls += 1
    if (calls === 1) await gate.promise
  })
  wakeup.wake()
  await flush()
  assert.equal(calls, 1)
  wakeup.wake()
  wakeup.wake()
  gate.resolve()
  await flush()
  await flush()
  assert.equal(calls, 2)
  wakeup.dispose()
})

test('does not lose future wakes after a runner failure', async () => {
  let calls = 0
  const failures = []
  const wakeup = createDispatchWakeup(error => failures.push(error))
  wakeup.bind(() => {
    calls += 1
    if (calls === 1) throw new Error('tick failed')
  })
  wakeup.wake()
  await flush()
  await flush()
  assert.equal(failures.length, 1)
  assert.equal(failures[0].message, 'tick failed')
  wakeup.wake()
  await flush()
  assert.equal(calls, 2)
  wakeup.dispose()
})

test('wakes before bind and wakes after dispose are ignored', async () => {
  let calls = 0
  const wakeup = createDispatchWakeup(error => { throw error })
  wakeup.wake()
  await flush()
  assert.equal(calls, 0)
  wakeup.bind(() => { calls += 1 })
  wakeup.wake()
  await flush()
  assert.equal(calls, 1)
  wakeup.dispose()
  wakeup.wake()
  await flush()
  assert.equal(calls, 1)
})

test('dispose during an active run suppresses the queued replay', async () => {
  const gate = deferred()
  let calls = 0
  const wakeup = createDispatchWakeup(error => { throw error })
  wakeup.bind(async () => {
    calls += 1
    if (calls === 1) await gate.promise
  })
  wakeup.wake()
  await flush()
  wakeup.wake()
  wakeup.dispose()
  gate.resolve()
  await flush()
  await flush()
  assert.equal(calls, 1)
})
