import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createSessionWatcher } from '@mofang/client'
import { appendComposerLine, clearRejectedModel, clearSentDraft, emptyDraft, prepareSubmission, shouldSendOnEnter } from '@mofang/react-app/features/task-create/task-intent'
import { defaultEffort, groupModelCandidates, resolveEffort } from '@mofang/react-app/features/task-create/model-catalog'
import { mergeEvents, newestSnapshot, taskStatus } from '@mofang/react-app/features/task-detail/task-progress'

const summary = {
  agent_id: 'pi', agent_version_id: 'version-1',
  model_candidates: [
    {
      model_binding_id: 'binding-a', selection: { provider: 'provider-a' },
      access: { state: 'available', verification: 'catalog_only' },
    },
    {
      model_binding_id: 'binding-b', selection: { provider: 'provider-b' },
      access: { state: 'available', verification: 'catalog_only' },
    },
  ],
}
const draft = { ...emptyDraft, goal: '  核验结果  ', provider: 'provider-a', version: 'version-1', binding: 'binding-a', revision: 4 }

test('composer submits only its chosen binding and trimmed goal', () => {
  assert.deepEqual(prepareSubmission('space-a', draft, summary).input, {
    workspace_id: 'space-a', agent_id: 'pi', expected_agent_version_id: 'version-1',
    model_binding_id: 'binding-a', goal: '核验结果', input_refs: [], approval_level: 'auto',
  })
  for (const patch of [{ provider: 'provider-b' }, { version: 'old' }, { goal: ' ' }, { goal: '问'.repeat(8001) }]) {
    assert.equal(prepareSubmission('space-a', { ...draft, ...patch }, summary).input, undefined)
  }
  assert.equal(prepareSubmission('space-a', draft, undefined).input, undefined)
  const restricted = access => ({ ...summary, model_candidates: [{ ...summary.model_candidates[0], access }] })
  assert.match(prepareSubmission('space-a', draft, restricted({ state: 'unavailable', reason: 'permission_denied' })).reason, /权限/)
  assert.match(prepareSubmission('space-a', draft, restricted({ state: 'cooldown', cooldown_until: '2026-12-15T12:00:00Z' })).reason, /预计恢复/)
})

test('model picker groups candidates by provider and filters by query', () => {
  const candidates = [
    {
      model_binding_id: 'binding-1',
      selection: { provider: 'p-deepseek', provider_label: 'DeepSeek 账号', model: 'deepseek-v4', model_label: 'DeepSeek-V4.1-Flash', route: 'p-deepseek/deepseek-v4' },
      access: { state: 'available', verification: 'catalog_only' },
    },
    {
      model_binding_id: 'binding-2',
      selection: { provider: 'p-agnes', provider_label: 'agnes-ai', model: 'agnes-2.5', model_label: 'agnes-2.5-flash', route: 'p-agnes/agnes-2.5' },
      access: { state: 'unavailable', reason: 'quota_exhausted', scope: 'account', cooldown_until: null },
    },
    {
      model_binding_id: 'binding-3',
      selection: { provider: 'p-deepseek', provider_label: 'DeepSeek 账号', model: 'deepseek-pro', model_label: 'DeepSeek-V4-Pro', route: 'p-deepseek/deepseek-pro' },
      access: { state: 'available', verification: 'catalog_only' },
    },
  ]
  assert.deepEqual(groupModelCandidates(candidates, '  ').map(group => [group.provider, group.label, group.models.map(model => model.model_binding_id)]), [
    ['p-deepseek', 'DeepSeek 账号', ['binding-1', 'binding-3']],
    ['p-agnes', 'agnes-ai', ['binding-2']],
  ])
  assert.deepEqual(groupModelCandidates(candidates, 'AGNES').map(group => group.label), ['agnes-ai'])
  assert.deepEqual(groupModelCandidates(candidates, 'v4').map(group => group.models.map(model => model.model_binding_id)), [['binding-1', 'binding-3']])
  assert.deepEqual(groupModelCandidates(candidates, 'missing'), [])
})

test('effort choices appear only when the candidate declares them', () => {
  const candidate = {
    model_binding_id: 'binding-1', selection: {}, access: {},
    effort_options: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'max', label: 'Max' }],
    default_effort_id: 'high',
  }
  assert.equal(defaultEffort(candidate), 'high')
  assert.equal(defaultEffort({ model_binding_id: 'binding-2' }), '')
  assert.equal(resolveEffort(candidate, 'max'), 'max')
  assert.equal(resolveEffort(candidate, ''), 'high')
  assert.equal(resolveEffort(candidate, 'stale'), 'high')
  assert.equal(resolveEffort({ model_binding_id: 'binding-2' }, 'high'), '')
  assert.equal(defaultEffort({ ...candidate, default_effort_id: null }), 'low')
})

test('filling a question appends on a new line without overwriting existing text', () => {
  assert.equal(appendComposerLine('', '问题一'), '问题一')
  assert.equal(appendComposerLine('   ', '问题一'), '问题一')
  assert.equal(appendComposerLine('已有内容', '问题一'), '已有内容\n问题一')
  assert.equal(appendComposerLine('已有内容\n', '问题一'), '已有内容\n问题一')
})

test('Enter leaves IME confirmation and Shift+Enter alone', () => {
  const enter = { key: 'Enter', keyCode: 13, isComposing: false, shiftKey: false }
  assert.ok(shouldSendOnEnter(enter))
  for (const patch of [{ keyCode: 229 }, { isComposing: true }, { shiftKey: true }, { key: 'Escape' }]) {
    assert.equal(shouldSendOnEnter({ ...enter, ...patch }), false)
  }
})

test('acknowledgement only clears the sent draft revision', () => {
  assert.deepEqual(clearSentDraft(draft, 4), { ...draft, goal: '', revision: 5 })
  const edited = { ...draft, goal: '下一项任务', revision: 5 }
  assert.equal(clearSentDraft(edited, 4), edited)
})

test('an outdated-model response clears only the rejected model selection', () => {
  const input = prepareSubmission('space-a', draft, summary).input
  const edited = { ...draft, goal: '下一项任务', revision: 5 }
  assert.deepEqual(clearRejectedModel(edited, input), { ...edited, binding: '', version: '', revision: 6 })
  const reselected = { ...edited, binding: 'binding-b' }
  assert.equal(clearRejectedModel(reselected, input), reselected)
  const updated = { ...edited, version: 'version-2' }
  assert.equal(clearRejectedModel(updated, input), updated)
})

test('task timeline deduplicates sequences and older snapshots cannot replace newer state', () => {
  const frame = sequence => ({ kind: 'event', event: { sequence, event_id: String(sequence) } })
  assert.deepEqual(mergeEvents([frame(2)], [frame(3), frame(1), frame(2)]), [frame(1), frame(2), frame(3)])
  const current = { revision: 4, event_cursor: { sequence: 6 } }
  assert.equal(newestSnapshot(current, { revision: 3, event_cursor: { sequence: 6 } }), current)
  assert.equal(newestSnapshot(current, { revision: 4, event_cursor: { sequence: 5 } }), current)
  assert.equal(taskStatus({ execution_state: 'Interrupting', task_result: 'pending' }), '已请求停止，等待确认')
  assert.equal(taskStatus({ execution_state: 'Unknown', task_result: 'pending' }), '执行状态待核查')
  assert.equal(taskStatus({ execution_state: 'Failed', task_result: 'delivery_failed' }), '交付失败')
})

test('session resumes from committed cursor after disconnect and deduplicates replay', async () => {
  const cursors = []
  const seen = []
  const frame = (sequence) => ({ kind: 'event', event: { sequence, event_id: 'event-' + sequence } })
  const watch = createSessionWatcher(async input => {
    cursors.push(input.after_event_id)
    if (cursors.length === 1) return { frames: [frame(2)], next_cursor: {} }
    if (cursors.length === 2) throw { code: 'PLATFORM_UNAVAILABLE', phase: 'transport', message: 'offline', diagnostic_id: 'test' }
    return { frames: [frame(2), frame(3)], next_cursor: null }
  })
  const done = Promise.withResolvers()
  const stop = watch({ session_id: 'session-a', after_event_id: 'event-1' }, event => {
    seen.push(event.kind === 'event' ? event.event.event_id : event.kind)
    if (seen.at(-1) === 'event-3') done.resolve()
  })
  try {
    await Promise.race([done.promise, delay(3000, undefined, { ref: false }).then(() => assert.fail('Event stream did not resume'))])
    assert.deepEqual(cursors, ['event-1', 'event-2', 'event-2'])
    assert.deepEqual(seen, ['event-2', 'error', 'heartbeat', 'event-3'])
  } finally {
    stop()
  }
})

test('closing a subscription discards a delayed result', async () => {
  const response = Promise.withResolvers()
  const seen = []
  const stop = createSessionWatcher(() => response.promise)({ session_id: 'old-session' }, frame => seen.push(frame))
  stop()
  response.resolve({ frames: [{ kind: 'event', event: { sequence: 1, event_id: 'late' } }], next_cursor: null })
  await delay(0)
  assert.deepEqual(seen, [])
})

test('session push hints wake the watcher immediately and closing unsubscribes', async () => {
  let notify
  let unsubscribed = false
  const cursors = []
  let calls = 0
  const watch = createSessionWatcher(async input => {
    cursors.push(input.after_event_id)
    calls++
    return calls === 1
      ? { frames: [], next_cursor: null }
      : { frames: [{ kind: 'event', event: { sequence: 1, event_id: 'event-1' } }], next_cursor: null }
  }, listener => { notify = listener; return () => { unsubscribed = true } }, 5000)
  const done = Promise.withResolvers()
  const seen = []
  const stop = watch({ session_id: 'session-push' }, frame => {
    seen.push(frame.kind === 'event' ? frame.event.event_id : frame.kind)
    done.resolve()
  })
  try {
    await delay(20)
    assert.equal(calls, 1)
    notify('other-session')
    await delay(20)
    assert.equal(calls, 1)
    notify('session-push')
    await Promise.race([done.promise, delay(300, undefined, { ref: false }).then(() => assert.fail('Push hint did not wake the watcher'))])
    assert.deepEqual(seen, ['event-1'])
    assert.deepEqual(cursors, [undefined, undefined])
  } finally {
    stop()
  }
  assert.equal(unsubscribed, true)
})

test('session watcher keeps a fallback poll when push hints are unavailable', async () => {
  let reads = 0
  const watch = createSessionWatcher(async () => {
    reads++
    return { frames: [], next_cursor: null }
  }, () => { throw new Error('unavailable') }, 20)
  const stop = watch({ session_id: 'session-fallback' }, () => {})
  try {
    await delay(70)
    assert.ok(reads >= 2, `expected fallback polls, got ${reads}`)
  } finally {
    stop()
  }
})
