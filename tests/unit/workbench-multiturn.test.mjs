import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachmentLimits } from '@mofang/contracts/public'
import { isInProgressExecutionState } from '@mofang/contracts/public'
import {
  assistantContent, assistantPhase, assistantPhaseHints, assistantPhaseLabels, commandForExecution, continuationGate,
  failureCodeFromTurns, failureHint, failureMessage, mergeTurnProgress,
  progressTitle, retryGate, stopActionGate, summarizeTurns, turnStatusLabel, turnStatusTone,
} from '@mofang/react-app/features/task-detail/task-progress'
import { deliveryAttemptLabel, deliveryAttempts } from '@mofang/react-app/features/deliveries/delivery-attempts'
import { createRetryFlow } from '@mofang/react-app/features/task-detail/retry-flow'
import {
  clearSentContinueDraft, clearSentDraft, describeAccess, describeAgentLimits, emptyContinueDraft, emptyDraft,
  prepareContinuation, prepareSubmission, runtimeLabel,
} from '@mofang/react-app/features/task-create/task-intent'
import {
  describeInputError, describeInputRef, formatInputBytes, isInputExpired, mergeInputRefs, removeInputRef,
} from '@mofang/react-app/features/task-create/input-attachments'
import {
  normalizeTaskSearch, taskEmptyMessage, taskSearchTotal,
} from '@mofang/react-app/features/task-detail/task-search'

const event = (id, type, sequence, turnId, payload) => ({
  kind: 'event', task_revision: 1,
  event: {
    event_id: id, event_version: 1, session_id: 'S-1', task_id: 'T-1', turn_id: turnId,
    execution_id: 'E-' + turnId, sequence, source: 'collector',
    occurred_at: '2026-12-15T02:00:00Z', received_at: '2026-12-15T02:00:00Z', event_type: type, payload,
  },
})

const inputRef = (id, name = id + '.txt') => ({
  input_id: id, workspace_id: 'W-1', version: 1, name, media_type: 'text/plain',
  size_bytes: 12, sha256: 'a'.repeat(64), expires_at: '2026-12-16T02:00:00Z',
})

const piSummary = {
  agent_id: 'pi', agent_version_id: 'pi-v1', label: 'Pi',
  model_candidates: [{ model_binding_id: 'b-1', selection: { provider: 'p-1' }, access: { state: 'available', verification: 'catalog_only' } }],
  runtime: 'pi',
  capabilities: { supports_interrupt: true, approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: 120000 },
  required_deliveries: [{ key: 'result', name: 'result.md' }],
}

test('retry entry consumes host action blockers and keeps local session/turn checks', () => {
  const task = { turn_id: 'U-1', execution_id: 'E-1', action_blockers: {} }
  const turn = { turn_id: 'U-1', execution_id: 'E-1', execution_state: 'Failed', status: 'execution_failed' }
  // No retry blocker means the host permits the action, regardless of the local state fields.
  assert.deepEqual(retryGate({ task, turn }), { allowed: true })
  // A blocker for another action does not gate retry.
  assert.deepEqual(retryGate({
    task: { ...task, action_blockers: { continue: 'unsettled' } },
    turn: { ...turn, execution_state: 'Succeeded', status: 'delivered' },
  }), { allowed: true })
  for (const [code, pattern] of [
    ['unsettled', /尚未结束/], ['pending_confirmation', /待确认/],
    ['delivered', /已交付/], ['not_retryable', /不可重试/],
  ]) {
    const gate = retryGate({ task: { ...task, action_blockers: { retry: code } }, turn })
    assert.equal(gate.allowed, false)
    assert.equal(gate.blocker, code)
    assert.match(gate.reason, pattern)
  }
  // A host that has not supplied blockers yet fails closed instead of guessing from execution_state.
  const unknown = retryGate({ task: { turn_id: 'U-1', execution_id: 'E-1' }, turn })
  assert.equal(unknown.allowed, false)
  assert.equal(unknown.blocker, 'unknown')
  assert.match(unknown.reason, /刷新任务/)
  const oldTurn = retryGate({ task, turn: { ...turn, turn_id: 'U-0' } })
  assert.equal(oldTurn.allowed, false)
  assert.equal(oldTurn.blocker, 'not_current')
  assert.match(oldTurn.reason, /当前轮次/)
  const staleAttempt = retryGate({ task, turn: { ...turn, execution_id: 'E-0' } })
  assert.equal(staleAttempt.allowed, false)
  assert.equal(staleAttempt.blocker, 'not_current')
  const revoked = retryGate({ task, turn, revoked: '会话已失效。' })
  assert.equal(revoked.allowed, false)
  assert.equal(revoked.blocker, 'session_unavailable')
  assert.match(revoked.reason, /会话已失效/)
})

test('task.retried events render a readable title with the new attempt number', () => {
  const retried = event('r1', 'task.retried', 6, 'U-1', { attempt_no: 2, previous_execution_id: 'E-1', execution_state: 'Queued' }).event
  assert.equal(progressTitle(retried), '重试已受理 · 第 2 次尝试')
})

test('delivery attempts list old and current attempts without hiding legacy single-attempt data', () => {
  const turn = {
    turn_id: 'U-1', turn_no: 1, execution_id: 'E-2', attempt_no: 2, task_result: 'delivered',
    runtime_outcome: 'normal', execution_state: 'Succeeded', failure_phase: null, items: [],
    attempts: [
      { attempt_no: 1, execution_id: 'E-1', task_result: 'execution_failed', runtime_outcome: 'failed',
        execution_state: 'Failed', failure_phase: 'execution', items: [] },
      { attempt_no: 2, execution_id: 'E-2', task_result: 'delivered', runtime_outcome: 'normal',
        execution_state: 'Succeeded', failure_phase: null, items: [] },
    ],
  }
  const attempts = deliveryAttempts(turn)
  assert.deepEqual(attempts.map(attempt => attempt.execution_id), ['E-1', 'E-2'])
  assert.equal(deliveryAttemptLabel(attempts[0], false), '第 1 次尝试 · 执行 E-1 · 历史尝试')
  assert.equal(deliveryAttemptLabel(attempts[1], true), '第 2 次尝试 · 执行 E-2 · 当前尝试')
  const legacy = deliveryAttempts({ ...turn, attempts: undefined, attempt_no: undefined })
  assert.equal(legacy.length, 1)
  assert.equal(legacy[0].attempt_no, 1)
  assert.equal(legacy[0].execution_id, 'E-2')
})

function retryHarness(options = {}) {
  const calls = { retry: [], lookup: [] }
  const phases = []
  const accepted = []
  let ids = 0
  const receipt = {
    task_id: 'T-1', session_id: 'S-1', turn_id: 'U-1', turn_no: 1, execution_id: 'E-2', attempt_no: 2,
    agent_version_id: 'pi-v1', revision: 4, execution_state: 'Queued', task_result: 'pending',
    connection_state: 'not_started', approval_summary: [], delivery_items: [], allowed_actions: ['cancel'],
    diagnostic_id: 'diag-1', event_cursor: { event_id: 'EV-2', sequence: 2 },
  }
  const client = {
    async retryTask(input, metadata) {
      calls.retry.push({ input, metadata })
      return options.retry ? options.retry(input, metadata, calls.retry.length) : receipt
    },
    async lookupRequest(input) {
      calls.lookup.push(input)
      return options.lookup ? options.lookup(input, calls.lookup.length) : { status: 'not_found' }
    },
  }
  const flow = createRetryFlow(client, {
    onChange: (taskId, phase) => phases.push({ taskId, phase }),
    onAccepted: (taskId, workspaceId) => accepted.push({ taskId, workspaceId }),
  }, { newKey: () => 'key-' + (++ids), newRequestId: () => 'req-' + (++ids) })
  return { flow, calls, phases, accepted }
}

const retryTaskView = (overrides = {}) => ({
  task_id: 'T-1', workspace_id: 'W-1', turn_id: 'U-1', execution_id: 'E-1', attempt_no: 1, revision: 3, ...overrides,
})
const retryTurnView = { turn_id: 'U-1', attempt_no: 1 }

test('cancelling the retry dialog sends nothing, and confirming sends once even on double click', async () => {
  const cancelled = retryHarness()
  assert.equal(cancelled.flow.open(retryTaskView(), retryTurnView), true)
  assert.equal(cancelled.flow.phaseOf('T-1').state, 'confirming')
  cancelled.flow.cancel('T-1')
  assert.equal(cancelled.flow.phaseOf('T-1').state, 'idle')
  assert.equal(cancelled.calls.retry.length, 0)
  assert.equal(cancelled.calls.lookup.length, 0)

  let release
  const pending = new Promise(resolve => { release = resolve })
  const confirmed = retryHarness({ retry: async (input, metadata) => {
    await pending
    return {
      task_id: input.task_id, session_id: 'S-1', turn_id: input.turn_id, turn_no: 1, execution_id: 'E-2', attempt_no: 2,
      agent_version_id: 'pi-v1', revision: 4, execution_state: 'Queued', task_result: 'pending',
      connection_state: 'not_started', approval_summary: [], delivery_items: [], allowed_actions: ['cancel'],
      diagnostic_id: 'diag-1', event_cursor: { event_id: 'EV-2', sequence: 2 }, metadata,
    }
  } })
  confirmed.flow.open(retryTaskView(), retryTurnView)
  const first = confirmed.flow.confirm('T-1')
  const second = confirmed.flow.confirm('T-1')
  assert.equal(confirmed.flow.phaseOf('T-1').state, 'sending')
  assert.equal(confirmed.calls.retry.length, 1)
  release()
  await Promise.all([first, second])
  assert.equal(confirmed.calls.retry.length, 1)
  assert.deepEqual(confirmed.calls.retry[0].input, {
    task_id: 'T-1', turn_id: 'U-1', execution_id: 'E-1', expected_revision: 3,
  })
  assert.equal(confirmed.calls.retry[0].metadata.idempotency_key, 'key-1')
  assert.equal(confirmed.calls.retry[0].metadata.request_id, 'req-2')
  const phase = confirmed.flow.phaseOf('T-1')
  // 202 only means accepted: the phase must not claim success or completion.
  assert.equal(phase.state, 'accepted')
  assert.match(phase.message, /已受理/)
  assert.match(phase.message, /第 2 次尝试/)
  assert.doesNotMatch(phase.message, /成功|已完成/)
  assert.deepEqual(confirmed.accepted, [{ taskId: 'T-1', workspaceId: 'W-1' }])
})

test('an uncertain retry reply is reconciled by the original key before any resend', async () => {
  const offline = new Error('offline')
  const found = retryHarness({
    retry: async () => { throw offline },
    lookup: async () => ({ status: 'found', resource: {
      operation: 'tasks.retry', task_id: 'T-1', turn_id: 'U-1', execution_id: 'E-2',
    } }),
  })
  found.flow.open(retryTaskView(), retryTurnView)
  await found.flow.confirm('T-1')
  assert.equal(found.flow.phaseOf('T-1').state, 'uncertain')
  assert.equal(found.flow.phaseOf('T-1').intent.key, 'key-1')
  // A pending reconciliation blocks opening a second confirmation with a fresh key.
  assert.equal(found.flow.open(retryTaskView(), retryTurnView), false)
  await found.flow.reconcile('T-1')
  assert.deepEqual(found.calls.lookup, [{ operation: 'tasks.retry', idempotency_key: 'key-1' }])
  assert.equal(found.calls.retry.length, 1)
  assert.equal(found.flow.phaseOf('T-1').state, 'accepted')
  assert.match(found.flow.phaseOf('T-1').message, /已受理/)

  let count = 0
  const resent = retryHarness({
    retry: async input => {
      count += 1
      if (count === 1) throw offline
      return {
        task_id: input.task_id, session_id: 'S-1', turn_id: input.turn_id, turn_no: 1, execution_id: 'E-2', attempt_no: 2,
        agent_version_id: 'pi-v1', revision: 4, execution_state: 'Queued', task_result: 'pending',
        connection_state: 'not_started', approval_summary: [], delivery_items: [], allowed_actions: ['cancel'],
        diagnostic_id: 'diag-1', event_cursor: { event_id: 'EV-2', sequence: 2 },
      }
    },
    lookup: async () => ({ status: 'not_found' }),
  })
  resent.flow.open(retryTaskView(), retryTurnView)
  await resent.flow.confirm('T-1')
  assert.equal(resent.flow.phaseOf('T-1').state, 'uncertain')
  await resent.flow.reconcile('T-1')
  assert.equal(resent.calls.lookup.length, 1)
  assert.equal(resent.calls.retry.length, 2)
  assert.equal(resent.calls.retry[0].metadata.idempotency_key, resent.calls.retry[1].metadata.idempotency_key)
  assert.notEqual(resent.calls.retry[0].metadata.request_id, resent.calls.retry[1].metadata.request_id)
  assert.equal(resent.flow.phaseOf('T-1').state, 'accepted')
})

test('a definitive retry rejection surfaces the diagnostic id and allows a new confirmation', async () => {
  const rejected = {
    code: 'REVISION_CONFLICT', phase: 'acceptance', message: '资源已更新，请刷新后再试。',
    next_action: 'refresh_snapshot', diagnostic_id: 'diag-9',
  }
  const harness = retryHarness({ retry: async () => { throw rejected } })
  harness.flow.open(retryTaskView(), retryTurnView)
  await harness.flow.confirm('T-1')
  const phase = harness.flow.phaseOf('T-1')
  assert.equal(phase.state, 'error')
  assert.match(phase.message, /重试未受理/)
  assert.match(phase.message, /诊断编号 diag-9/)
  assert.equal(harness.calls.lookup.length, 0)
  assert.equal(harness.flow.open(retryTaskView(), retryTurnView), true)
})

test('continuation gating consumes host blockers and never derives policy from local state', () => {
  const base = { turn_id: 'U-1', action_blockers: {} }
  // A host that permits continuation wins even when local state looks settled or stale.
  assert.deepEqual(continuationGate(base), { canSend: true })
  assert.deepEqual(continuationGate({ turn_id: 'U-1', action_blockers: {}, stale: true }), { canSend: true })
  for (const [code, pattern] of [['unsettled', /尚未结束/], ['pending_confirmation', /待确认/]]) {
    const gate = continuationGate({ ...base, action_blockers: { continue: code } })
    assert.equal(gate.canSend, false)
    assert.equal(gate.blocker, code)
    assert.match(gate.reason, pattern)
  }
  const unknown = continuationGate({ turn_id: 'U-1' })
  assert.equal(unknown.canSend, false)
  assert.equal(unknown.blocker, 'unknown')
  assert.match(unknown.reason, /刷新任务/)
  const missing = continuationGate({ ...base, turn_id: undefined })
  assert.equal(missing.canSend, false)
  assert.equal(missing.blocker, 'missing_turn')
  assert.equal(isInProgressExecutionState('Queued'), true)
  assert.equal(isInProgressExecutionState('Running'), true)
  assert.equal(isInProgressExecutionState('Finalizing'), true)
  assert.equal(isInProgressExecutionState('Unknown'), false)
  assert.equal(isInProgressExecutionState('NeedsAttention'), false)
  assert.equal(isInProgressExecutionState('Succeeded'), false)
})

test('stop feedback from an older execution never appears on the new turn', () => {
  const pending = { busy: true, pending: { key: 'stop-1' }, executionId: 'E-1' }
  assert.equal(commandForExecution(pending, 'E-1'), pending)
  assert.equal(commandForExecution(pending, 'E-2'), undefined)
  assert.equal(commandForExecution(pending, undefined), undefined)
  assert.equal(commandForExecution(undefined, 'E-1'), undefined)
})

test('turn status labels distinguish clarification and null execution rows', () => {
  assert.equal(turnStatusLabel({ status: 'awaiting_input', execution_state: 'Succeeded' }), '等待补充信息')
  assert.equal(turnStatusLabel({ status: 'pending', execution_state: 'Queued' }), '排队中')
  assert.equal(turnStatusLabel({ status: 'delivered', execution_state: 'Succeeded' }), '已交付')
  assert.equal(turnStatusLabel({ status: 'execution_failed', execution_state: null }), '执行失败')
  assert.equal(turnStatusTone({ status: 'awaiting_input', execution_state: 'Succeeded' }), 'running')
  assert.equal(turnStatusTone({ status: 'delivered', execution_state: 'Succeeded' }), 'success')
  assert.equal(turnStatusTone({ status: 'cancelled', execution_state: null }), 'neutral')
  assert.deepEqual(progressTitle(event('e', 'delivery.updated', 2, 'U-1', { item: { status: 'verified' }, artifact_ids: [] }).event), '成果已通过核验')
  assert.equal(progressTitle(event('e2', 'runtime.failed', 3, 'U-1', { code: 'X', diagnostic_id: 'd', failure_phase: 'execution' }).event), '执行失败 · X')
  assert.equal(progressTitle(event('e3', 'assistant.message.start', 4, 'U-1', { message_id: 'E-1-m1', channel: 'answer' }).event), 'AI 回答开始')
  assert.equal(progressTitle(event('e4', 'assistant.message.end', 5, 'U-1', { message_id: 'E-1-m1', channel: 'thinking' }).event), 'AI 思考完成')
})

test('turn summaries expose latest turn number and reject empty lists', () => {
  assert.equal(summarizeTurns(undefined), undefined)
  assert.equal(summarizeTurns([]), undefined)
  const summary = summarizeTurns([
    { turn_id: 'U-1', turn_no: 1, status: 'delivered', execution_id: 'E-1', created_at: '2026-12-15T01:00:00Z' },
    { turn_id: 'U-2', turn_no: 2, status: 'pending', execution_id: 'E-2', created_at: '2026-12-15T02:00:00Z' },
  ])
  assert.equal(summary.count, 2)
  assert.equal(summary.latest.turn_no, 2)
  assert.equal(summary.label, '第 2 轮 · 进行中')
})

test('assistant streams and progress events stay scoped to their turn and deduplicate', () => {
  const frames = [
    event('a1', 'assistant.answer', 1, 'U-1', { delta: '旧回答' }),
    event('t2', 'assistant.thinking', 2, 'U-2', { delta: '思考' }),
    event('a2', 'assistant.answer', 3, 'U-2', { delta: '新' }),
    event('a3', 'assistant.answer', 4, 'U-2', { delta: '回答' }),
  ]
  assert.deepEqual(assistantContent(frames, 'U-2'), { thinking: '思考', answer: '新回答', tools: [], messages: [] })
  assert.deepEqual(assistantContent(frames), { thinking: '思考', answer: '旧回答新回答', tools: [], messages: [] })
  const persisted = [event('e2', 'execution.state_changed', 2, 'U-2', { execution_state: 'Running', task_result: 'pending' }).event]
  const merged = mergeTurnProgress(persisted, frames, 'U-2')
  assert.deepEqual(merged.map(item => item.event_id), ['e2'])
  const live = event('e3', 'execution.state_changed', 3, 'U-2', { execution_state: 'Succeeded', task_result: 'delivered' })
  assert.deepEqual(mergeTurnProgress([], [live, frames[1]], 'U-2').map(item => item.event_id), ['e3'])
  assert.deepEqual(mergeTurnProgress([live.event], [live, live], 'U-2').map(item => item.event_id), ['e3'])
})

test('assistant phase drives header label, hint and tooltip text', () => {
  assert.equal(assistantPhase({ running: true, thinking: '', answer: '' }), 'preparing')
  assert.equal(assistantPhase({ running: true, thinking: '想一想', answer: '' }), 'thinking')
  assert.equal(assistantPhase({ running: true, thinking: '想一想', answer: '回答' }), 'answering')
  assert.equal(assistantPhase({ running: false, thinking: '想一想', answer: '回答' }), 'done')
  assert.equal(assistantPhase({ running: false, thinking: '', answer: '' }), 'done')
  assert.equal(assistantPhaseLabels.done, '已思考')
  assert.match(assistantPhaseHints.thinking, /思考/)
  assert.match(assistantPhaseHints.answering, /生成回答/)
  assert.match(assistantPhaseHints.done, /完成/)
})

test('runtime failure codes map to user-facing reasons and keep unknown codes', () => {
  assert.equal(failureHint('stream_incomplete'), '回答达到长度上限被截断')
  assert.equal(failureHint('request_failed'), '模型请求失败')
  assert.equal(failureHint('X'), undefined)
  assert.equal(failureHint(undefined), undefined)
  assert.equal(failureMessage({ code: 'stream_incomplete', failure_phase: 'execution' }),
    '回答达到长度上限被截断（stream_incomplete · 执行）')
  assert.equal(failureMessage({ code: 'X', failure_phase: 'preparation' }), 'X（准备）')
  // The retired workspace failure phase no longer has a user-facing label (T01 §9.1 calibration).
  assert.equal(failureMessage({ code: 'X', failure_phase: 'workspace' }), 'X（undefined）')
  assert.equal(progressTitle(event('e', 'runtime.failed', 2, 'U-1',
    { code: 'stream_incomplete', diagnostic_id: 'd', failure_phase: 'execution' }).event), '执行失败 · 回答达到长度上限被截断')
  const turns = [
    { errors: [{ event_id: '1', code: 'invalid_answer', diagnostic_id: 'd1', failure_phase: 'execution', occurred_at: '2026-12-15T02:00:00Z' }] },
    { errors: [{ event_id: '2', code: 'stream_incomplete', diagnostic_id: 'd2', failure_phase: 'execution', occurred_at: '2026-12-15T02:00:00Z' }] },
  ]
  assert.equal(failureCodeFromTurns(turns, 'd2'), 'stream_incomplete')
  assert.equal(failureCodeFromTurns(turns, 'missing'), undefined)
  assert.equal(failureCodeFromTurns(undefined, 'd2'), undefined)
  assert.equal(failureCodeFromTurns(turns, null), undefined)
})

test('reserved tool-call events assemble leniently without breaking assistant streams', () => {
  const toolFrame = (id, type, sequence, payload) => ({
    kind: 'event', task_revision: 1,
    event: {
      event_id: id, event_version: 1, session_id: 'S-1', task_id: 'T-1', turn_id: 'U-1',
      execution_id: 'E-1', sequence, source: 'collector',
      occurred_at: '2026-12-15T02:00:00Z', received_at: '2026-12-15T02:00:00Z', event_type: type, payload,
    },
  })
  const frames = [
    toolFrame('c1', 'assistant.tool_call', 1, { tool_call_id: 'C-1', tool_name: 'search', status: 'running', input_summary: '关键词' }),
    toolFrame('c2', 'assistant.tool_call', 2, { tool_call_id: 'C-1', tool_name: 'search', status: 'succeeded', output_summary: '3 条结果' }),
    toolFrame('c3', 'assistant.tool_call', 3, { tool_call_id: 'C-2', tool_name: 'fetch', status: 'failed', input_summary: 'url' }),
    toolFrame('c4', 'assistant.tool_call', 4, { tool_call_id: 'C-3', tool_name: 'broken', status: 'unknown' }),
    toolFrame('c5', 'assistant.answer', 5, { delta: '回答' }),
  ]
  const content = assistantContent(frames, 'U-1')
  assert.equal(content.answer, '回答')
  assert.deepEqual(content.tools, [
    { tool_call_id: 'C-1', tool_name: 'search', status: 'succeeded', input: '关键词', output: '3 条结果' },
    { tool_call_id: 'C-2', tool_name: 'fetch', status: 'failed', input: 'url' },
  ])
})

test('continuation payloads trim messages, keep attachment refs and clear only the sent revision', () => {
  const task = { task_id: 'T-1', session_id: 'S-1', turn_id: 'U-1' }
  const ref = inputRef('in-1')
  const draft = { ...emptyContinueDraft, message: '  继续分析  ', inputRefs: [ref], revision: 2 }
  assert.deepEqual(prepareContinuation(task, draft).input, {
    task_id: 'T-1', session_id: 'S-1', expected_turn_id: 'U-1', message: '继续分析', input_refs: ['in-1'],
    approval_level: 'auto',
  })
  for (const bad of [{ message: '   ' }, { message: '问'.repeat(8001) }, { inputRefs: Array.from({ length: 33 }, (_, index) => inputRef('in-' + index)) }]) {
    const result = prepareContinuation(task, { ...draft, ...bad })
    assert.equal(result.input, undefined)
    assert.ok(result.reason)
  }
  assert.equal(prepareContinuation({ ...task, turn_id: undefined }, draft).input, undefined)
  const cleared = clearSentContinueDraft(draft, 2)
  assert.deepEqual(cleared, { message: '', inputRefs: [], revision: 3, approvalLevel: 'auto' })
  assert.equal(cleared.inputRefs?.length, 0)
  assert.equal(clearSentContinueDraft({ ...draft, revision: 3 }, 2).message, '  继续分析  ')
})

test('new-task submission carries attachments and clears them only on acceptance', () => {
  const ref = inputRef('in-1')
  const draft = { ...emptyDraft, goal: '  分析附件  ', provider: 'p-1', version: 'pi-v1', binding: 'b-1', inputRefs: [ref], revision: 1 }
  assert.deepEqual(prepareSubmission('W-1', draft, piSummary).input, {
    workspace_id: 'W-1', agent_id: 'pi', expected_agent_version_id: 'pi-v1',
    model_binding_id: 'b-1', goal: '分析附件', input_refs: ['in-1'], approval_level: 'auto',
  })
  const many = { ...draft, inputRefs: Array.from({ length: 33 }, (_, index) => inputRef('in-' + index)) }
  assert.match(prepareSubmission('W-1', many, piSummary).reason, /附件数量/)
  const cleared = clearSentDraft(draft, 1)
  assert.equal(cleared.goal, '')
  assert.deepEqual(cleared.inputRefs, [])
  assert.equal(clearSentDraft({ ...draft, goal: '改过', revision: 2 }, 1).goal, '改过')
})

test('agent runtime descriptions come only from published capabilities and delivery lists', () => {
  assert.equal(runtimeLabel('pi'), 'Pi')
  assert.equal(runtimeLabel('codex'), 'Codex')
  assert.equal(runtimeLabel('custom'), 'custom')
  const pi = describeAgentLimits(piSummary).join(' · ')
  assert.match(pi, /引擎：Pi/)
  assert.match(pi, /不支持工具调用/)
  assert.match(pi, /不支持审批/)
  assert.match(pi, /仅经网关联网/)
  assert.match(pi, /支持中断/)
  assert.match(pi, /超时 120 秒/)
  assert.match(pi, /必交：result\.md/)
  const codex = describeAgentLimits({
    ...piSummary, runtime: 'codex',
    capabilities: { supports_interrupt: false, approval_mode: 'required', allowed_tools: ['shell'], network: 'disabled', execution_timeout_ms: 60000 },
    required_deliveries: [{ key: 'report', name: 'report.md' }, { key: 'data', name: 'data.csv' }],
  }).join(' · ')
  assert.match(codex, /引擎：Codex/)
  assert.match(codex, /工具：shell/)
  assert.match(codex, /需要人工审批/)
  assert.match(codex, /不联网/)
  assert.match(codex, /不支持中断/)
  assert.match(codex, /必交：report\.md、data\.csv/)
  assert.equal(describeAccess({ state: 'unavailable', reason: 'runtime_incompatible', scope: 'route', cooldown_until: null }), '执行引擎不可用或版本不兼容。')
})

test('attachment errors are classified and same-name or oversized batches stay recoverable', () => {
  const duplicate = describeInputError({ code: 'INPUT_NAME_CONFLICT', phase: 'platform', message: '附件存在重名，请改名后重试。', diagnostic_id: 'diag-1' })
  assert.match(duplicate.message, /附件存在重名/)
  assert.match(duplicate.message, /诊断编号 diag-1/)
  assert.match(describeInputError({ code: 'INPUT_TOO_LARGE', phase: 'transport', message: 'x', diagnostic_id: 'd' }).message, /附件大小超过上限/)
  assert.match(describeInputError({ code: 'INPUT_TOO_MANY', phase: 'transport', message: 'x', diagnostic_id: 'd' }).message, /附件数量超过上限/)
  assert.match(describeInputError({ code: 'INPUT_UNSUPPORTED_TYPE', phase: 'platform', message: 'x', diagnostic_id: 'd' }).message, /附件类型不支持/)
  assert.match(describeInputError({ code: 'INPUT_REF_UNAVAILABLE', phase: 'platform', message: 'x', diagnostic_id: 'd' }).message, /引用的附件已过期、无权访问或不可用/)
  assert.match(describeInputError(new Error('offline')).message, /无法连接本机平台/)

  const first = inputRef('in-1', 'notes.txt')
  const second = inputRef('in-2', 'notes.txt')
  const third = inputRef('in-3', 'other.txt')
  const conflict = mergeInputRefs([first], [third, second])
  assert.deepEqual(conflict.refs.map(ref => ref.input_id), ['in-1', 'in-3'])
  assert.equal(conflict.problem.code, 'INPUT_NAME_CONFLICT')
  assert.match(conflict.problem.message, /notes\.txt/)
  const kept = mergeInputRefs([first], [second])
  assert.deepEqual(kept.refs.map(ref => ref.input_id), ['in-1'])
  assert.equal(kept.problem.code, 'INPUT_NAME_CONFLICT')
  assert.deepEqual(removeInputRef([first, third], 'in-1').map(ref => ref.input_id), ['in-3'])

  const full = Array.from({ length: attachmentLimits.maxCount }, (_, index) => inputRef('full-' + index, 'f' + index + '.txt'))
  const over = mergeInputRefs(full, [inputRef('extra', 'extra.txt')])
  assert.equal(over.problem.code, 'INPUT_TOO_MANY')
  assert.equal(over.refs.length, attachmentLimits.maxCount)

  assert.equal(formatInputBytes(12), '12 B')
  assert.equal(formatInputBytes(2048), '2.0 KB')
  assert.equal(formatInputBytes(2 * 1024 * 1024), '2.0 MB')
  assert.equal(isInputExpired(first, Date.parse('2026-12-17T00:00:00Z')), true)
  assert.equal(isInputExpired(first, Date.parse('2026-12-15T00:00:00Z')), false)
  assert.match(describeInputRef(first), /text\/plain · 12 B · 有效至/)
})

test('the composer exposes stop only for executions the host marks cancellable', () => {
  const running = { allowed_actions: ['cancel'], action_blockers: { continue: 'unsettled', retry: 'unsettled' }, turn_id: 'U-1' }
  assert.deepEqual(stopActionGate(running), { allowed: true })
  assert.equal(continuationGate(running).canSend, false)
  assert.match(continuationGate(running).reason, /尚未结束/)
  const settled = { allowed_actions: [], action_blockers: {}, turn_id: 'U-1' }
  assert.equal(stopActionGate(settled).allowed, false)
  assert.match(stopActionGate(settled).reason, /没有可以停止/)
  const uncertain = { allowed_actions: ['inspect', 'review'], action_blockers: { continue: 'pending_confirmation' }, turn_id: 'U-1' }
  assert.equal(stopActionGate(uncertain).allowed, false)
})

test('task search normalizes input and describes results without leaking hidden counts', () => {
  assert.equal(normalizeTaskSearch('  研究助手  '), '研究助手')
  assert.equal(normalizeTaskSearch('T-17'), 'T-17')
  assert.equal(normalizeTaskSearch('report 2026'), 'report 2026')
  assert.equal(normalizeTaskSearch(''), undefined)
  assert.equal(normalizeTaskSearch('   '), undefined)
  assert.equal(normalizeTaskSearch('x'.repeat(65)), undefined)
  for (const bad of ['100%', 'a\\b', 'a/b', 'a:b', 'a*b', '<script>', 'a\nb']) {
    assert.equal(normalizeTaskSearch(bad), undefined, bad)
  }
  assert.equal(taskSearchTotal(12, 3), '命中 12 个任务')
  assert.equal(taskSearchTotal(undefined, 3), '命中 3 个任务')
  assert.equal(taskEmptyMessage(true), '没有匹配的任务')
  assert.equal(taskEmptyMessage(false), '暂无任务')
})
