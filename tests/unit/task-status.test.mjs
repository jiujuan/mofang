import assert from 'node:assert/strict'
import { test } from 'node:test'
import { taskStatusTone } from '../../packages/react-app/dist/features/task-detail/task-progress.js'

test('task status tone maps delivery and execution states to dot tones', () => {
  assert.equal(taskStatusTone({ execution_state: 'Succeeded', task_result: 'delivered' }), 'success')
  assert.equal(taskStatusTone({ execution_state: 'Finalizing', task_result: 'delivery_failed' }), 'danger')
  assert.equal(taskStatusTone({ execution_state: 'Running', task_result: 'pending' }), 'running')
  assert.equal(taskStatusTone({ execution_state: 'Queued', task_result: 'pending' }), 'running')
  assert.equal(taskStatusTone({ execution_state: 'Failed', task_result: 'pending' }), 'danger')
  assert.equal(taskStatusTone({ execution_state: 'TimedOut', task_result: 'pending' }), 'danger')
  assert.equal(taskStatusTone({ execution_state: 'NeedsAttention', task_result: 'pending' }), 'danger')
  assert.equal(taskStatusTone({ execution_state: 'Cancelled', task_result: 'cancelled' }), 'neutral')
  assert.equal(taskStatusTone({ execution_state: 'Interrupted', task_result: 'interrupted' }), 'neutral')
})
