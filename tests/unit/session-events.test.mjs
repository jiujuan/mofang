import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createSessionWatcher } from '@mofang/client'

const event = (sequence, event_id = 'event-' + sequence) => ({ kind: 'event', event: { sequence, event_id } })

test('session watcher keeps retained events after a leading retention gap', async () => {
  const cursors = []
  const seen = []
  let calls = 0
  const stop = createSessionWatcher(async input => {
    cursors.push(input.after_event_id)
    calls++
    if (calls === 1) {
      return {
        frames: [
          { kind: 'gap', from_sequence: 1, to_sequence: 2, reason: 'retained',
            snapshot: { event_cursor: { event_id: 'event-5', sequence: 5 } } },
          event(3), event(4),
        ],
        next_cursor: null,
      }
    }
    return { frames: [], next_cursor: null }
  }, undefined, 20)({ session_id: 'session-gap' }, frame => {
    seen.push(frame.kind === 'event' ? frame.event.event_id : frame.kind)
  })
  try {
    for (let attempt = 0; attempt < 50 && cursors.length < 2; attempt++) await delay(10)
    assert.equal(cursors.length, 2)
    assert.equal(cursors[0], undefined)
    assert.equal(cursors[1], 'event-4')
    assert.deepEqual(seen, ['gap', 'event-3', 'event-4'])
  } finally {
    stop()
  }
})

test('session watcher uses streaming poll options only while assistant deltas are arriving', async () => {
  const reads = []
  let calls = 0
  const stop = createSessionWatcher(async input => {
    reads.push(input)
    calls++
    if (calls === 1) return { frames: [{ kind: 'event', event: { event_id: 'event-1', sequence: 1, event_type: 'assistant.answer', payload: { delta: '第一段' } } }], next_cursor: null }
    if (calls === 2) return { frames: [{ kind: 'event', event: { event_id: 'event-2', sequence: 2, event_type: 'runtime.finished', payload: { outcome: 'normal' } } }], next_cursor: null }
    return { frames: [], next_cursor: null }
  }, undefined, 40, { fallbackMs: 10, limit: 100 })({ session_id: 'session-stream' }, () => {})
  try {
    for (let attempt = 0; attempt < 50 && reads.length < 3; attempt++) await delay(10)
    assert.equal(reads.length, 3)
    assert.equal(reads[0].limit, undefined)
    assert.equal(reads[1].limit, 100)
    assert.equal(reads[1].after_event_id, 'event-1')
    assert.equal(reads[2].limit, undefined)
  } finally {
    stop()
  }
})

test('session watcher advances to the trusted snapshot cursor after a gap-only page', async () => {
  const cursors = []
  const seen = []
  let calls = 0
  const stop = createSessionWatcher(async input => {
    cursors.push(input.after_event_id)
    calls++
    if (calls === 1) {
      return {
        frames: [{ kind: 'gap', from_sequence: 1, to_sequence: 2, reason: 'expired',
          snapshot: { event_cursor: { event_id: 'event-2', sequence: 2 } } }],
        next_cursor: null,
      }
    }
    if (calls === 2) return { frames: [event(3)], next_cursor: null }
    return { frames: [], next_cursor: null }
  }, undefined, 20)({ session_id: 'session-expired' }, frame => {
    seen.push(frame.kind === 'event' ? frame.event.event_id : frame.kind)
  })
  try {
    for (let attempt = 0; attempt < 50 && seen.length < 2; attempt++) await delay(10)
    assert.deepEqual(cursors.slice(0, 2), [undefined, 'event-2'])
    assert.deepEqual(seen, ['gap', 'event-3'])
  } finally {
    stop()
  }
})
