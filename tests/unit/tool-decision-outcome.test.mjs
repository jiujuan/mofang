// Pure tool decision outcome mapping: approval status and stored decisions map to stable worker outcomes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildToolDecisionRecord, deniedOutcome, denyExistingToolDecision, outcomeFromApproval, outcomeOfRecord,
  reasonCodeOf, updateToolDecisionOutcome,
} from '@mofang/platform-core/execution/tool-decision-outcome'

const approval = (overrides = {}) => ({
  id: 'approval-1',
  executionId: 'execution-1',
  commandId: 'command-1',
  generation: 'generation-1',
  requestId: 'request-1',
  revision: 3,
  toolName: 'shell.exec',
  riskLevel: 'high',
  status: 'Pending',
  argumentsHash: 'hash-1',
  argumentSummary: 'shell.exec command=git',
  requesterId: 'member-1',
  requestedAt: 100,
  expiresAt: 200,
  decidedAt: null,
  decidedBy: null,
  decisionReason: null,
  ...overrides,
})

test('reasonCodeOf keeps known policy codes and falls back for stale values', () => {
  assert.equal(reasonCodeOf('approval_granted', 'approval_rejected'), 'approval_granted')
  assert.equal(reasonCodeOf('legacy_reason', 'approval_rejected'), 'approval_rejected')
  assert.equal(reasonCodeOf(null, 'approval_invalidated'), 'approval_invalidated')
  assert.equal(reasonCodeOf(undefined, 'approval_timed_out'), 'approval_timed_out')
})

test('outcomeFromApproval maps every approval status to the worker decision', () => {
  const cases = [
    [{ status: 'Approved', decisionReason: 'approval_granted' }, 'allow', 'approval_granted'],
    [{ status: 'Approved', decisionReason: null }, 'allow', 'approval_granted'],
    [{ status: 'Rejected', decisionReason: null }, 'deny', 'approval_rejected'],
    [{ status: 'Pending' }, 'pending_approval', 'approval_required'],
    [{ status: 'Expired' }, 'deny', 'approval_timed_out'],
    [{ status: 'Cancelled' }, 'deny', 'execution_stopped'],
    [{ status: 'Superseded' }, 'deny', 'approval_invalidated'],
    [{ status: 'Invalidated', decisionReason: 'worker_disconnected' }, 'deny', 'worker_disconnected'],
    [{ status: 'Invalidated', decisionReason: 'legacy_reason' }, 'deny', 'approval_invalidated'],
  ]
  for (const [overrides, decision, reasonCode] of cases) {
    const outcome = outcomeFromApproval(approval(overrides))
    assert.deepEqual(outcome, {
      decision,
      reasonCode,
      toolName: 'shell.exec',
      argumentsHash: 'hash-1',
      argumentSummary: 'shell.exec command=git',
    })
  }
})

const record = (overrides = {}) => ({
  executionId: 'execution-1', requestId: 'request-1', generation: 'generation-1', commandId: 'command-1',
  revision: 4, decision: 'pending_approval', reasonCode: 'approval_required', toolName: 'fs.write',
  argumentsHash: 'hash-2', argumentSummary: 'fs.write path=a.txt', approvalId: 'approval-1',
  createdAt: 100, updatedAt: 120, ...overrides,
})

const outcome = (overrides = {}) => ({
  decision: 'allow', reasonCode: 'approval_granted', toolName: 'fs.write',
  argumentsHash: 'hash-2', argumentSummary: 'fs.write path=a.txt', ...overrides,
})

test('updateToolDecisionOutcome rewrites outcome fields and points at the new approval', () => {
  const existing = record()
  const updated = updateToolDecisionOutcome(existing, outcome({ decision: 'deny', reasonCode: 'approval_rejected' }),
    'approval-2', 200)
  assert.deepEqual(updated, {
    ...existing, decision: 'deny', reasonCode: 'approval_rejected', approvalId: 'approval-2', updatedAt: 200,
  })
  assert.equal(updated.revision, 4)
  assert.equal(updated.createdAt, 100)
  assert.equal(updated.approvalId, 'approval-2')
})

test('denyExistingToolDecision keeps the original approvalId and revision', () => {
  const existing = record({ decision: 'allow', reasonCode: 'policy_allowed' })
  const denied = denyExistingToolDecision(existing, 'worker_timeout', 200)
  assert.deepEqual(denied, {
    ...existing, decision: 'deny', reasonCode: 'worker_timeout', updatedAt: 200,
  })
  assert.equal(denied.approvalId, existing.approvalId)
  assert.equal(denied.revision, existing.revision)
  assert.equal(denied.createdAt, existing.createdAt)
})

test('buildToolDecisionRecord creates a full row from identity fields and the outcome', () => {
  const built = buildToolDecisionRecord({
    executionId: 'execution-1', requestId: 'request-1', generation: 'generation-1', commandId: 'command-1',
    revision: 2, createdAt: 100, approvalId: 'approval-1',
  }, outcome(), 150)
  assert.deepEqual(built, {
    executionId: 'execution-1', requestId: 'request-1', generation: 'generation-1', commandId: 'command-1',
    revision: 2, decision: 'allow', reasonCode: 'approval_granted', toolName: 'fs.write',
    argumentsHash: 'hash-2', argumentSummary: 'fs.write path=a.txt', approvalId: 'approval-1',
    createdAt: 100, updatedAt: 150,
  })
  const localDenial = buildToolDecisionRecord({
    executionId: 'execution-1', requestId: 'request-2', generation: 'generation-1', commandId: 'command-1',
    revision: 2, createdAt: 90, approvalId: null,
  }, outcome({ decision: 'deny', reasonCode: 'invalid_arguments', argumentSummary: 'shell.exec' }), 95)
  assert.equal(localDenial.approvalId, null)
  assert.equal(localDenial.decision, 'deny')
  assert.equal(localDenial.createdAt, 90)
  assert.equal(localDenial.updatedAt, 95)
})

test('outcomeOfRecord restores stored decisions and deniedOutcome builds a deny from approval metadata', () => {
  assert.deepEqual(outcomeOfRecord({
    executionId: 'execution-1', requestId: 'request-1', generation: 'generation-1', commandId: 'command-1',
    revision: 3, decision: 'pending_approval', reasonCode: 'approval_required', toolName: 'fs.write',
    argumentsHash: 'hash-2', argumentSummary: 'fs.write path=a.txt', approvalId: 'approval-2',
    createdAt: 100, updatedAt: 120,
  }), {
    decision: 'pending_approval', reasonCode: 'approval_required', toolName: 'fs.write',
    argumentsHash: 'hash-2', argumentSummary: 'fs.write path=a.txt',
  })
  assert.deepEqual(deniedOutcome(approval(), 'execution_stopped'), {
    decision: 'deny', reasonCode: 'execution_stopped', toolName: 'shell.exec',
    argumentsHash: 'hash-1', argumentSummary: 'shell.exec command=git',
  })
})
