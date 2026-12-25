import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Task, connectionStateForExecution, runtimeOutcomeForExecution, taskOf, taskResultForExecution,
} from '@mofang/platform-core/tasks/task'
import {
  actionBlockersForState, allowedTaskActions, canCancelBeforeSend, canContinue, canRequestCancel, canRetry, cancelDecision,
  continuationBlocker, isPendingConfirmationState, isTerminalExecutionState, isUnsettledExecutionState,
  pendingConfirmationStates, retryBlocker, retryableExecutionStates, selectRetrySnapshots, terminalExecutionStates,
  unsettledExecutionStates,
} from '@mofang/platform-core/tasks/task-policy'

const row = ({ execution = {}, start = {}, task = {}, turn = {}, session = {} } = {}) => ({
  task: {
    id: 'T-1', ownerId: 'U-1', workspaceId: 'W-1', agentVersionId: 'V-1', goal: '目标', instructions: null,
    result: 'pending', diagnosticId: 'D-1', revision: 3, updatedAt: Date.UTC(2026, 11, 15), ...task,
  },
  session: { id: 'S-1', lastSequence: 4, ...session },
  turn: { id: 'U-1', turnNo: 1, status: 'pending', ...turn },
  execution: {
    id: 'E-1', turnId: 'U-1', attemptNo: 1, state: 'Queued', revision: 1, createdAt: Date.UTC(2026, 11, 15),
    startedAt: null, runtimeEndedAt: null, runtimeOutcome: null, failurePhase: null, errorCode: null,
    deadlineAt: null, stopRequestedAt: null, stopReason: null, ...execution,
  },
  start: { id: 'C-1', phase: 'pending', generation: null, revision: 1, sentAt: null, ...start },
  eventId: 'EV-1', specJson: '{}', contextJson: '{}', environmentJson: '{}',
})

test('task policy classifies unsettled, pending-confirmation and terminal execution states', () => {
  assert.deepEqual(pendingConfirmationStates, ['Unknown', 'NeedsAttention'])
  assert.deepEqual(terminalExecutionStates, ['Cancelled', 'Interrupted', 'TimedOut', 'Failed', 'Succeeded'])
  for (const state of ['Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting',
    'Recovering', 'Unknown', 'NeedsAttention', 'Finalizing']) {
    assert.equal(isUnsettledExecutionState(state), true, state)
    assert.equal(isTerminalExecutionState(state), false, state)
    assert.equal(canContinue(row({ execution: { state } })), false, state)
  }
  for (const state of terminalExecutionStates) {
    assert.equal(isUnsettledExecutionState(state), false, state)
    assert.equal(isTerminalExecutionState(state), true, state)
    assert.equal(canContinue(row({ execution: { state } })), true, state)
  }
  assert.equal(isUnsettledExecutionState('FutureState'), false)
  assert.equal(isTerminalExecutionState('FutureState'), false)
  assert.equal(canContinue(row({ execution: { state: 'FutureState' } })), false)
  assert.deepEqual(unsettledExecutionStates.filter(state => state !== 'Queued'), [
    'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Unknown', 'NeedsAttention', 'Finalizing',
  ])
})

test('continuation blocker distinguishes pending confirmation from other unsettled turns', () => {
  for (const state of pendingConfirmationStates) {
    assert.equal(continuationBlocker(row({ execution: { state } })), 'pending_confirmation')
    assert.equal(isPendingConfirmationState(state), true)
  }
  for (const state of ['Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Finalizing']) {
    assert.equal(continuationBlocker(row({ execution: { state } })), 'unsettled')
    assert.equal(isPendingConfirmationState(state), false)
  }
  for (const state of terminalExecutionStates) {
    assert.equal(continuationBlocker(row({ execution: { state } })), undefined)
  }
})

test('cancel policy separates pre-send cancellation, interrupt, idempotent stop and unsupported states', () => {
  assert.equal(canCancelBeforeSend(row({ execution: { state: 'Queued' }, start: { phase: 'pending' } })), true)
  assert.equal(canCancelBeforeSend(row({ execution: { state: 'Preparing' }, start: { phase: 'claimed' } })), true)
  assert.equal(canCancelBeforeSend(row({ execution: { state: 'Queued' }, start: { phase: 'sending' } })), false)
  assert.equal(canCancelBeforeSend(row({ execution: { state: 'Starting' }, start: { phase: 'sending' } })), false)
  assert.equal(canRequestCancel(row({ execution: { state: 'Running' } })), true)
  assert.equal(canRequestCancel(row({ execution: { state: 'Finalizing' } })), false)
  const decisions = {
    Queued: 'cancel_before_send', Preparing: 'cancel_before_send', Starting: 'interrupt', Running: 'interrupt',
    Cancelled: 'already_stopped', Interrupting: 'already_stopped', Interrupted: 'already_stopped',
    TimedOut: 'already_stopped', Unknown: 'unsupported', Failed: 'unsupported', Succeeded: 'unsupported',
    Finalizing: 'unsupported', Recovering: 'unsupported', NeedsAttention: 'unsupported', WaitingApproval: 'unsupported',
  }
  for (const [state, expected] of Object.entries(decisions)) {
    const pending = state === 'Queued' ? 'pending' : 'claimed'
    assert.equal(cancelDecision(row({ execution: { state }, start: { phase: pending } })), expected, state)
  }
  assert.deepEqual(allowedTaskActions(row({ execution: { state: 'Queued' } })), ['cancel'])
  assert.deepEqual(allowedTaskActions(row({ execution: { state: 'Running' } })), ['cancel'])
  assert.deepEqual(allowedTaskActions(row({ execution: { state: 'Unknown' } })), ['inspect', 'review'])
  assert.deepEqual(allowedTaskActions(row({ execution: { state: 'NeedsAttention' } })), ['inspect', 'review'])
  assert.deepEqual(allowedTaskActions(row({ execution: { state: 'Succeeded' } })), [])
})

test('retry policy allows only settled failed or stopped attempts and stays separate from continuation', () => {
  assert.deepEqual([...retryableExecutionStates].sort(), ['Cancelled', 'Failed', 'Interrupted', 'TimedOut'])
  for (const state of retryableExecutionStates) {
    const retryable = row({ execution: { state } })
    assert.equal(retryBlocker(retryable), undefined, state)
    assert.equal(canRetry(retryable), true, state)
    assert.deepEqual(allowedTaskActions(retryable), ['retry'], state)
    assert.equal(taskOf(retryable).canRetry, true, state)
  }
  for (const state of pendingConfirmationStates) {
    assert.equal(retryBlocker(row({ execution: { state } })), 'pending_confirmation')
    assert.equal(canRetry(row({ execution: { state } })), false)
  }
  for (const state of ['Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Finalizing']) {
    assert.equal(retryBlocker(row({ execution: { state } })), 'unsettled', state)
    assert.equal(canRetry(row({ execution: { state } })), false, state)
  }
  const delivered = row({ execution: { state: 'Succeeded' } })
  assert.equal(retryBlocker(delivered), 'delivered')
  assert.equal(canRetry(delivered), false)
  assert.deepEqual(allowedTaskActions(delivered), [])
  assert.equal(taskOf(row({ execution: { state: 'Failed', attemptNo: 2 } })).attemptNo, 2)
})

test('execution projection maps states, failure phases and connection states deterministically', () => {
  assert.equal(taskResultForExecution('Queued'), 'pending')
  assert.equal(taskResultForExecution('Finalizing'), 'pending')
  assert.equal(taskResultForExecution('Cancelled'), 'cancelled')
  assert.equal(taskResultForExecution('Interrupted'), 'interrupted')
  assert.equal(taskResultForExecution('TimedOut'), 'timed_out')
  assert.equal(taskResultForExecution('Succeeded'), 'delivered')
  assert.equal(taskResultForExecution('Failed', 'preparation'), 'execution_failed')
  assert.equal(taskResultForExecution('Failed', 'workspace'), 'execution_failed')
  assert.equal(taskResultForExecution('Failed', 'execution'), 'execution_failed')
  assert.equal(taskResultForExecution('Failed', 'delivery'), 'delivery_failed')
  assert.equal(taskResultForExecution('Failed'), 'execution_failed')

  assert.equal(runtimeOutcomeForExecution('Finalizing'), 'normal')
  assert.equal(runtimeOutcomeForExecution('Succeeded'), 'normal')
  assert.equal(runtimeOutcomeForExecution('Failed', 'delivery'), 'normal')
  assert.equal(runtimeOutcomeForExecution('Interrupted'), 'interrupted')
  assert.equal(runtimeOutcomeForExecution('TimedOut'), 'interrupted')
  assert.equal(runtimeOutcomeForExecution('Failed', 'workspace'), null)
  assert.equal(runtimeOutcomeForExecution('Failed', 'execution'), 'failed')
  assert.equal(runtimeOutcomeForExecution('Unknown'), 'unknown')
  assert.equal(runtimeOutcomeForExecution('Running'), null)

  assert.equal(connectionStateForExecution('Queued'), 'not_started')
  assert.equal(connectionStateForExecution('Preparing'), 'not_started')
  assert.equal(connectionStateForExecution('Starting'), 'connecting')
  assert.equal(connectionStateForExecution('Running'), 'connected')
  assert.equal(connectionStateForExecution('Interrupting'), 'suspect')
  assert.equal(connectionStateForExecution('Unknown'), 'disconnected')
  assert.equal(connectionStateForExecution('Finalizing'), 'closed')
  assert.equal(connectionStateForExecution('Succeeded'), 'closed')
  assert.equal(connectionStateForExecution('FutureState'), 'not_started')
})

test('Task domain object owns receipt projection and continuation behavior', () => {
  const deliveries = [{ key: 'result', required: true, status: 'pending' }]
  const queued = taskOf(row())
  assert.ok(queued instanceof Task)
  assert.equal(queued.continuable, false)
  assert.equal(queued.settled, false)
  assert.equal(queued.needsConfirmation, false)
  assert.equal(queued.canCancelBeforeSend, true)
  assert.deepEqual(queued.receipt(deliveries), {
    task_id: 'T-1', agent_version_id: 'V-1', session_id: 'S-1', turn_id: 'U-1', turn_no: 1,
    execution_id: 'E-1', attempt_no: 1, revision: 3, execution_state: 'Queued', task_result: 'pending',
    connection_state: 'not_started', approval_summary: [], delivery_items: deliveries,
    allowed_actions: ['cancel'], action_blockers: { continue: 'unsettled', retry: 'unsettled' },
    diagnostic_id: 'D-1', event_cursor: { sequence: 4, event_id: 'EV-1' },
  })

  const unknown = taskOf(row({
    task: { result: 'pending' }, execution: { state: 'Unknown', errorCode: 'STOP_UNCONFIRMED', runtimeOutcome: 'unknown' },
  }))
  assert.equal(unknown.needsConfirmation, true)
  assert.equal(unknown.blocker, 'pending_confirmation')
  assert.equal(unknown.continuable, false)
  assert.deepEqual(unknown.allowedActions, ['inspect', 'review'])
  assert.equal(unknown.connectionState, 'disconnected')

  const delivered = taskOf(row({
    task: { result: 'delivered', revision: 5 }, turn: { status: 'delivered' },
    execution: { state: 'Succeeded', runtimeOutcome: 'normal', failurePhase: 'delivery' },
  }))
  assert.equal(delivered.settled, true)
  assert.equal(delivered.continuable, true)
  assert.equal(delivered.result, 'delivered')
  assert.equal(delivered.connectionState, 'closed')
  assert.deepEqual(delivered.allowedActions, [])
  assert.equal(delivered.receipt(deliveries).task_result, 'delivered')

  const running = taskOf(row({
    task: { result: 'pending' }, execution: { state: 'Running', runtimeOutcome: 'normal' },
    start: { phase: 'sending', generation: 'G-1' },
  }))
  assert.equal(running.continuable, false)
  assert.equal(running.connectionState, 'connected')
  assert.deepEqual(running.allowedActions, ['cancel'])
})

test('selectRetrySnapshots keeps first fixed snapshots and only the latest environment row', () => {
  const spec = { kind: 'spec', sequence: 1, contentJson: 'spec-1' }
  const context = { kind: 'context', sequence: 1, contentJson: 'context-1' }
  const policy = { kind: 'policy', sequence: 1, contentJson: 'policy-1' }
  const env1 = { kind: 'environment', sequence: 1, contentJson: 'env-1' }
  const env2 = { kind: 'environment', sequence: 2, contentJson: 'env-2' }
  const env5 = { kind: 'environment', sequence: 5, contentJson: 'env-5' }
  const extraSpec = { kind: 'spec', sequence: 2, contentJson: 'spec-2' }
  const snapshots = [context, env1, extraSpec, spec, env2, env5, policy]

  const picked = selectRetrySnapshots(snapshots)
  assert.deepEqual(picked, [context, spec, env5, policy])
  // The latest environment row is returned by reference, matching the repository's original identity check.
  assert.equal(picked.find(snapshot => snapshot.kind === 'environment'), env5)
  // Missing kinds simply yield the available subset; required-kind validation stays in the application layer.
  assert.deepEqual(selectRetrySnapshots([spec, extraSpec, env1, env2]), [spec, env2])
  assert.deepEqual(selectRetrySnapshots([]), [])
})

test('actionBlockersForState reports only the codes the page consumes', () => {
  assert.deepEqual(actionBlockersForState('Queued'), { continue: 'unsettled', retry: 'unsettled' })
  for (const state of pendingConfirmationStates) {
    assert.deepEqual(actionBlockersForState(state), { continue: 'pending_confirmation', retry: 'pending_confirmation' })
  }
  for (const state of ['Preparing', 'Running', 'Finalizing']) {
    assert.deepEqual(actionBlockersForState(state), { continue: 'unsettled', retry: 'unsettled' })
  }
  for (const state of retryableExecutionStates) {
    assert.deepEqual(actionBlockersForState(state), {})
  }
  assert.deepEqual(actionBlockersForState('Succeeded'), { retry: 'delivered' })
  assert.deepEqual(actionBlockersForState('FutureState'), { retry: 'not_retryable' })
})
