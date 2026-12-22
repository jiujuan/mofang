// Pure tool decision outcome mapping: approval status and stored decisions map to stable worker outcomes.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  deniedOutcome, outcomeFromApproval, outcomeOfRecord, reasonCodeOf,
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
