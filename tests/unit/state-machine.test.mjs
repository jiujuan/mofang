import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  canTransitionExecution, executionStates, executionTransitionEvent, holdsSlots, inspectableExecutionStates,
  isExecutionState, isInspectableExecutionState, slotHoldingStates, transitionOrigins,
} from '../../packages/platform-core/dist/execution/state-machine.js'

test('execution state sets classify capacity, terminal and inspectable states', () => {
  assert.equal(executionStates.length, 15)
  for (const state of executionStates) assert.equal(isExecutionState(state), true, state)
  assert.equal(isExecutionState('FutureState'), false)

  assert.deepEqual(slotHoldingStates, [
    'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting', 'Recovering', 'Unknown', 'NeedsAttention',
  ])
  for (const state of slotHoldingStates) assert.equal(holdsSlots(state), true, state)
  for (const state of ['Queued', 'Finalizing', 'Cancelled', 'Interrupted', 'TimedOut', 'Failed', 'Succeeded', 'FutureState']) {
    assert.equal(holdsSlots(state), false, state)
  }

  assert.deepEqual(inspectableExecutionStates, [
    'Starting', 'Running', 'Interrupting', 'Recovering', 'Unknown', 'NeedsAttention',
  ])
  for (const state of executionStates) {
    assert.equal(isInspectableExecutionState(state), inspectableExecutionStates.includes(state), state)
  }
})

test('transition table preserves legal execution origins and rejects unknown or illegal moves', () => {
  const dispatched = ['Starting', 'Running', 'Interrupting', 'Recovering', 'NeedsAttention', 'Unknown']
  assert.deepEqual(transitionOrigins, {
    Queued: ['Preparing'],
    Preparing: ['Queued'],
    Starting: ['Preparing'],
    Running: ['Starting', 'Recovering', 'Unknown', 'NeedsAttention'],
    WaitingApproval: [],
    Interrupting: ['Starting', 'Running'],
    Recovering: [],
    Unknown: ['Starting', 'Running', 'Interrupting', 'Recovering', 'NeedsAttention'],
    NeedsAttention: [],
    Finalizing: dispatched,
    Cancelled: ['Queued', 'Preparing', 'Unknown', 'NeedsAttention'],
    Interrupted: dispatched,
    TimedOut: dispatched,
    Failed: ['Preparing', 'Finalizing', ...dispatched],
    Succeeded: ['Finalizing'],
  })

  assert.equal(canTransitionExecution('Queued', 'Preparing'), true)
  assert.equal(canTransitionExecution('Preparing', 'Queued'), true)
  assert.equal(canTransitionExecution('Preparing', 'Starting'), true)
  assert.equal(canTransitionExecution('Running', 'Finalizing'), true)
  assert.equal(canTransitionExecution('Finalizing', 'Succeeded'), true)
  assert.equal(canTransitionExecution('Unknown', 'Cancelled'), true)
  assert.equal(canTransitionExecution('Running', 'Failed'), true)

  assert.equal(canTransitionExecution('Queued', 'Running'), false)
  assert.equal(canTransitionExecution('Preparing', 'Succeeded'), false)
  assert.equal(canTransitionExecution('Succeeded', 'Running'), false)
  assert.equal(canTransitionExecution('Queued', 'NeedsAttention'), false)
  assert.equal(canTransitionExecution('Queued', 'FutureState'), false)
  assert.equal(canTransitionExecution('FutureState', 'Preparing'), false)
})

test('transition events map target states to their session event type and source', () => {
  assert.deepEqual(executionTransitionEvent('Finalizing'), { eventType: 'runtime.finished', source: 'adapter' })
  assert.deepEqual(executionTransitionEvent('Succeeded'), { eventType: 'delivery.updated', source: 'collector' })
  for (const state of executionStates.filter(state => state !== 'Finalizing' && state !== 'Succeeded')) {
    assert.deepEqual(
      executionTransitionEvent(state),
      { eventType: 'execution.state_changed', source: 'platform' },
      state,
    )
  }
})
