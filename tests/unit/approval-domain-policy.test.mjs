// Unit tests for pure approval precheck, actor authorization, commit guard and decision plan rules.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  approvalBindingMatches,
  approvalCommitGuardPasses,
  approvalRiskMatches,
  authorizeApprovalPrecheckActor,
  evaluateApprovalPrecheck,
  planApprovalCancellation,
  planApprovalDecision,
  planApprovalInvalidation,
  planBulkApprovalExpiry,
  planSingleApprovalExpiry,
} from '@mofang/platform-core/governance/approval-policy'

const now = 1_797_210_000_000

function makeActor(overrides = {}) {
  return { actorId: 'user-1', instanceId: 'instance-1', activeRole: 'Member', ...overrides }
}

function makeApproval(overrides = {}) {
  return {
    id: 'approval-1', executionId: 'exec-1', commandId: 'cmd-1', generation: 'gen-1',
    requestId: 'req-1', revision: 3, toolName: 'fs_write', riskLevel: 'high',
    status: 'Pending', argumentsHash: 'hash-abc', argumentSummary: 'summary',
    requesterId: 'user-1', requestedAt: now - 10_000, expiresAt: now + 60_000,
    decidedAt: null, decidedBy: null, decisionReason: null, ...overrides,
  }
}

function makeRow(overrides = {}) {
  return {
    start: { id: 'cmd-1', generation: 'gen-1' },
    execution: { state: 'Running' },
    ...overrides,
  }
}

function makePolicy(overrides = {}) {
  return {
    schema_version: 1, policy_rules_version: 1, allowed_tools: ['fs_write'],
    approval_mode: 'required', approval_level: 'auto',
    tools: [{ tool_id: 'fs_write', risk_level: 'high' }],
    ...overrides,
  }
}

function makePrecheckInput(overrides = {}) {
  return {
    approval: makeApproval(),
    actor: makeActor(),
    input: { decision: 'approve', expectedRevision: 3, argumentsHash: 'hash-abc' },
    now,
    row: makeRow(),
    policy: makePolicy(),
    ...overrides,
  }
}

// Mirrors the application pattern: clock() runs only after actor authorization returns undefined.
function runCallerPrecheck({ approval, actor, review, input, row, policy, clock }) {
  const authError = authorizeApprovalPrecheckActor({ approval, actor, review, decision: input.decision })
  if (authError) return { authError }
  const at = clock()
  return { now: at, result: evaluateApprovalPrecheck({ approval, actor, input, now: at, row, policy }) }
}

test('approvalBindingMatches and approvalRiskMatches check exact binding and policy risk', () => {
  const approval = makeApproval()
  assert.equal(approvalBindingMatches(approval, makeRow()), true)
  assert.equal(approvalBindingMatches(approval, makeRow({ start: { id: 'other', generation: 'gen-1' } })), false)
  assert.equal(approvalBindingMatches(approval, makeRow({ start: { id: 'cmd-1', generation: null } })), false)
  assert.equal(approvalBindingMatches(approval, makeRow({ execution: { state: 'Succeeded' } })), false)
  assert.equal(approvalBindingMatches(approval, undefined), false)

  assert.equal(approvalRiskMatches(approval, makePolicy()), true)
  assert.equal(approvalRiskMatches(approval, makePolicy({ tools: [{ tool_id: 'fs_write', risk_level: 'low' }] })), false)
  assert.equal(approvalRiskMatches(approval, makePolicy({ tools: [] })), false)
  assert.equal(approvalRiskMatches(approval, undefined), false)
})

test('authorizeApprovalPrecheckActor rejects missing row or non-owner without review, and propagates PlatformError', () => {
  const actor = makeActor()
  const missing = authorizeApprovalPrecheckActor({
    approval: undefined, actor, review: true, decision: 'approve',
  })
  assert.equal(missing?.code, 'APPROVAL_NOT_ALLOWED')

  const thirdParty = makeApproval({ requesterId: 'user-2' })
  assert.equal(authorizeApprovalPrecheckActor({
    approval: thirdParty, actor, review: false, decision: 'approve',
  })?.code, 'APPROVAL_NOT_ALLOWED')

  // Even with the review flag true, a role lacking approval.review fails inside authorizeApprovalDecision.
  assert.equal(authorizeApprovalPrecheckActor({
    approval: thirdParty, actor, review: true, decision: 'reject',
  })?.code, 'ROLE_FORBIDDEN')

  assert.equal(authorizeApprovalPrecheckActor({
    approval: makeApproval(), actor, review: false, decision: 'approve',
  }), undefined)
})

test('insufficient permission plus expired approval returns auth error without consuming clock', () => {
  let clockCalls = 0
  const clock = () => { clockCalls += 1; return now }
  const expired = makeApproval({ expiresAt: now - 1 })
  const thirdParty = { ...expired, requesterId: 'user-2' }

  const denied = runCallerPrecheck({
    approval: thirdParty, actor: makeActor(), review: false,
    input: { decision: 'approve', expectedRevision: 3, argumentsHash: 'hash-abc' },
    row: makeRow(), policy: makePolicy(), clock,
  })
  assert.equal(denied.authError?.code, 'APPROVAL_NOT_ALLOWED')
  assert.equal(denied.result, undefined)
  assert.equal(clockCalls, 0)

  const allowed = runCallerPrecheck({
    approval: expired, actor: makeActor(), review: false,
    input: { decision: 'approve', expectedRevision: 3, argumentsHash: 'hash-abc' },
    row: makeRow(), policy: makePolicy(), clock,
  })
  assert.equal(clockCalls, 1)
  assert.equal(allowed.result.kind, 'commit_and_reject')
})

test('evaluateApprovalPrecheck keeps status-before-expire and expire-before-hash ordering', () => {
  const defensive = evaluateApprovalPrecheck(makePrecheckInput({ approval: undefined }))
  assert.equal(defensive.kind, 'throw')
  assert.equal(defensive.error.code, 'APPROVAL_NOT_ALLOWED')

  // status non-Pending wins over expiry, with no write plan and therefore no expiry side effect.
  const decidedExpired = evaluateApprovalPrecheck(makePrecheckInput({
    approval: makeApproval({ status: 'Approved', expiresAt: now - 1 }),
  }))
  assert.deepEqual(decidedExpired.kind, 'throw')
  assert.equal(decidedExpired.error.code, 'APPROVAL_ALREADY_DECIDED')

  // Boundary expiresAt === now expires; expire_bulk plan is preserved.
  const expired = evaluateApprovalPrecheck(makePrecheckInput({
    approval: makeApproval({ expiresAt: now, argumentsHash: 'changed-hash', revision: 99 }),
  }))
  assert.equal(expired.kind, 'commit_and_reject')
  assert.deepEqual(expired.write, { type: 'expire_bulk', now })
  assert.deepEqual(expired.audit, { outcome: 'Expired', reasonCode: 'approval_timed_out' })
  assert.equal(expired.error.code, 'APPROVAL_EXPIRED')
  assert.equal(expired.error.fieldErrors, undefined)
  assert.deepEqual(expired.settle, { id: 'approval-1', decision: 'reject', reason: 'approval_timed_out' })
})

test('evaluateApprovalPrecheck prioritizes hash mismatch over revision conflict with distinct details', () => {
  const hashAndRevision = evaluateApprovalPrecheck(makePrecheckInput({
    input: { decision: 'reject', expectedRevision: 99, argumentsHash: 'wrong-hash' },
  }))
  assert.equal(hashAndRevision.kind, 'commit_and_reject')
  assert.deepEqual(hashAndRevision.write, {
    type: 'invalidate_one', approvalId: 'approval-1', now, reason: 'approval_invalidated',
  })
  assert.deepEqual(hashAndRevision.audit, { outcome: 'Invalidated', reasonCode: 'approval_invalidated' })
  assert.equal(hashAndRevision.error.code, 'APPROVAL_INVALIDATED')
  assert.deepEqual(hashAndRevision.error.fieldErrors, [{ field: 'arguments_hash', code: 'changed' }])
  assert.deepEqual(hashAndRevision.settle, {
    id: 'approval-1', decision: 'reject', reason: 'approval_invalidated',
  })

  const revisionOnly = evaluateApprovalPrecheck(makePrecheckInput({
    input: { decision: 'approve', expectedRevision: 4, argumentsHash: 'hash-abc' },
  }))
  assert.equal(revisionOnly.kind, 'throw')
  assert.equal(revisionOnly.error.code, 'REVISION_CONFLICT')
  assert.deepEqual(revisionOnly.error.fieldErrors, [{ field: 'expected_revision', code: 'stale' }])
})

test('evaluateApprovalPrecheck invalidates binding/risk mismatch without field details and returns ready otherwise', () => {
  const bindingMismatch = evaluateApprovalPrecheck(makePrecheckInput({
    row: makeRow({ start: { id: 'other-cmd', generation: 'gen-1' } }),
  }))
  assert.equal(bindingMismatch.kind, 'commit_and_reject')
  assert.equal(bindingMismatch.write.type, 'invalidate_one')
  assert.equal(bindingMismatch.error.code, 'APPROVAL_INVALIDATED')
  assert.equal(bindingMismatch.error.fieldErrors, undefined)

  const riskMismatch = evaluateApprovalPrecheck(makePrecheckInput({
    policy: makePolicy({ tools: [{ tool_id: 'fs_write', risk_level: 'low' }] }),
  }))
  assert.equal(riskMismatch.kind, 'commit_and_reject')
  assert.equal(riskMismatch.error.code, 'APPROVAL_INVALIDATED')
  assert.equal(riskMismatch.error.fieldErrors, undefined)

  const ready = evaluateApprovalPrecheck(makePrecheckInput())
  assert.deepEqual(ready, { kind: 'ready' })
})

test('approvalCommitGuardPasses checks pending status, revision, hash and binding together', () => {
  const current = makeApproval()
  const input = { expectedRevision: 3, argumentsHash: 'hash-abc' }
  assert.equal(approvalCommitGuardPasses(current, input, makeRow()), true)
  assert.equal(approvalCommitGuardPasses(undefined, input, makeRow()), false)
  assert.equal(approvalCommitGuardPasses(makeApproval({ status: 'Rejected' }), input, makeRow()), false)
  assert.equal(approvalCommitGuardPasses(current, { ...input, expectedRevision: 4 }, makeRow()), false)
  assert.equal(approvalCommitGuardPasses(current, { ...input, argumentsHash: 'other' }, makeRow()), false)
  assert.equal(approvalCommitGuardPasses(current, input, makeRow({ start: { id: 'cmd-1', generation: 'g2' } })), false)
  assert.equal(approvalCommitGuardPasses(current, input, makeRow({ execution: { state: 'Succeeded' } })), false)
  assert.equal(approvalCommitGuardPasses(current, input, undefined), false)
})

test('pending approval transition planners emit exact filters and patches', () => {
  assert.deepEqual(planBulkApprovalExpiry(now), {
    filter: { scope: 'expired_before', now },
    patch: { status: 'Expired', decidedAt: null, decisionReason: null },
  })
  assert.deepEqual(planSingleApprovalExpiry('approval-1', now), {
    filter: { scope: 'approval', approvalId: 'approval-1' },
    patch: { status: 'Expired', decidedAt: now, decisionReason: 'approval_timed_out' },
  })
  assert.deepEqual(planApprovalCancellation('exec-1', now), {
    filter: { scope: 'execution', executionId: 'exec-1' },
    patch: { status: 'Cancelled', decidedAt: now, decisionReason: 'execution_stopped' },
  })
  assert.deepEqual(planApprovalInvalidation('approval-1', now, 'worker_disconnected'), {
    filter: { scope: 'approval', approvalId: 'approval-1' },
    patch: { status: 'Invalidated', decidedAt: now, decisionReason: 'worker_disconnected' },
  })
})

test('planApprovalDecision produces decide patch and shared audit/receipt reason code', () => {
  const approved = planApprovalDecision({
    decision: 'approve', actorId: 'user-1', now, expectedRevision: 3, approvalId: 'approval-1',
  })
  assert.deepEqual(approved, {
    approvalId: 'approval-1', expectedRevision: 3, status: 'Approved',
    decidedAt: now, decidedBy: 'user-1', reason: 'approval_granted', decisionCode: 'approval_granted',
  })

  const rejected = planApprovalDecision({
    decision: 'reject', actorId: 'approver-9', now, expectedRevision: 5, approvalId: 'approval-2',
  })
  assert.deepEqual(rejected, {
    approvalId: 'approval-2', expectedRevision: 5, status: 'Rejected',
    decidedAt: now, decidedBy: 'approver-9', reason: 'approval_rejected', decisionCode: 'approval_rejected',
  })
})
