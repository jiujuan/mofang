// Tool call projection unit coverage: ordered formal tool events, approval status mapping, duplicate matching
// and hard-boundary denial reasons without raw arguments.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collapseAdjacentDenials, projectToolCalls } from '@mofang/react-app/features/task-detail/tool-call-projection'

const hash = 'a'.repeat(64)
const event = (id, type, payload, executionId = 'E-1') => ({
  event_id: id, event_type: type, execution_id: executionId, payload,
})
const approval = (overrides = {}) => ({
  approval_id: 'AP-1', execution_id: 'E-1', tool_name: 'fs.write', risk_level: 'low', status: 'Pending',
  argument_summary: 'fs.write path=out/a.txt content_bytes=4', arguments_hash: hash,
  approval_level: 'auto', task_title: '生成文件', requester_id: 'U-1',
  requested_at: 100, expires_at: 200, decided_at: null, decision_reason: null, revision: 1,
  ...overrides,
})

test('formal tool events project in order through running, succeeded and failed', () => {
  const events = [
    event('e1', 'tool.requested', { tool_name: 'fs.read', arguments_hash: hash, argument_summary: 'fs.read path=out/a.md' }),
    event('e2', 'tool.decided', {
      tool_name: 'fs.read', arguments_hash: hash, decision: 'allow',
      reason_code: 'allowed_workspace_operation', argument_summary: 'fs.read path=out/a.md',
    }),
    event('e3', 'tool.started', { tool_name: 'fs.read', request_id: 'R-1' }),
    event('e4', 'tool.finished', { tool_name: 'fs.read', request_id: 'R-1', duration_ms: 12, result_summary: 'completed' }),
    event('e5', 'tool.requested', { tool_name: 'shell.exec', arguments_hash: hash, argument_summary: 'shell.exec command=ls' }),
    event('e6', 'tool.decided', {
      tool_name: 'shell.exec', arguments_hash: hash, decision: 'deny',
      reason_code: 'command_not_allowed', argument_summary: 'shell.exec command=ls',
    }),
  ]
  const calls = projectToolCalls(events)
  assert.deepEqual(calls.map(call => [call.toolName, call.status, call.argumentSummary]), [
    ['fs.read', 'succeeded', 'fs.read path=out/a.md'],
    ['shell.exec', 'denied', 'shell.exec command=ls'],
  ])
  assert.equal(calls[0].durationMs, 12)
  assert.equal(calls[0].resultSummary, 'completed')
  assert.equal(calls[1].reasonCode, 'command_not_allowed')
  assert.equal(JSON.stringify(calls).includes('content='), false)

  const failed = projectToolCalls([
    event('f1', 'tool.requested', { tool_name: 'fs.write', arguments_hash: hash, argument_summary: 'fs.write path=out/a.txt' }),
    event('f2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'allow',
      reason_code: 'allowed_workspace_operation', argument_summary: 'fs.write path=out/a.txt',
    }),
    event('f3', 'tool.started', { tool_name: 'fs.write', request_id: 'R-2' }),
    event('f4', 'tool.failed', { tool_name: 'fs.write', request_id: 'R-2', duration_ms: 4, error_summary: 'disk full' }),
  ])
  assert.equal(failed[0].status, 'failed')
  assert.equal(failed[0].errorSummary, 'disk full')
  assert.equal(failed[0].durationMs, 4)
})

test('approval statuses map to pending, running, denied, expired and invalidated tool states', () => {
  const events = [
    event('e1', 'tool.requested', { tool_name: 'fs.write', arguments_hash: hash, argument_summary: 'fs.write path=out/a.txt' }),
    event('e2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.txt',
    }),
  ]
  const statusFor = overrides => projectToolCalls(events, [approval(overrides)])[0]
  assert.deepEqual(
    [statusFor({}).status, statusFor({}).approvalId, statusFor({}).reasonCode],
    ['pending', 'AP-1', 'approval_required'],
  )
  assert.equal(statusFor({ status: 'Approved' }).status, 'running')
  const rejected = statusFor({ status: 'Rejected', decision_reason: 'approval_rejected' })
  assert.equal(rejected.status, 'denied')
  assert.equal(rejected.reasonCode, 'approval_rejected')
  assert.equal(statusFor({ status: 'Expired', decision_reason: 'approval_timed_out' }).status, 'expired')
  assert.equal(statusFor({ status: 'Cancelled' }).status, 'invalidated')
  assert.equal(statusFor({ status: 'Superseded' }).status, 'invalidated')
  assert.equal(statusFor({ status: 'Invalidated', decision_reason: 'approval_invalidated' }).status, 'invalidated')

  // An approved request that later finishes reports success regardless of the approval status.
  const finished = projectToolCalls([
    ...events,
    event('e3', 'tool.started', { tool_name: 'fs.write', request_id: 'R-1' }),
    event('e4', 'tool.finished', { tool_name: 'fs.write', request_id: 'R-1', duration_ms: 8, result_summary: 'completed' }),
  ], [approval({ status: 'Approved' })])
  assert.equal(finished[0].status, 'succeeded')
  assert.equal(finished[0].approvalId, 'AP-1')
})

test('approvals match by execution, tool and hash and duplicate calls consume them in request order', () => {
  const events = [
    event('e1', 'tool.requested', { tool_name: 'fs.write', arguments_hash: hash, argument_summary: 'fs.write path=out/a.txt' }),
    event('e2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.txt',
    }),
    event('e3', 'tool.requested', { tool_name: 'fs.write', arguments_hash: hash, argument_summary: 'fs.write path=out/a.txt' }),
    event('e4', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.txt',
    }),
  ]
  const approvals = [
    approval({ approval_id: 'AP-2', status: 'Rejected', requested_at: 300, decision_reason: 'approval_rejected' }),
    approval({ approval_id: 'AP-1', status: 'Pending', requested_at: 100 }),
    approval({ approval_id: 'AP-3', execution_id: 'E-2', status: 'Pending', requested_at: 50 }),
    approval({ approval_id: 'AP-4', arguments_hash: 'b'.repeat(64), status: 'Pending', requested_at: 60 }),
  ]
  const calls = projectToolCalls(events, approvals)
  assert.deepEqual(calls.map(call => [call.approvalId, call.status]), [
    ['AP-1', 'pending'],
    ['AP-2', 'denied'],
  ])
  // Two identical running calls bind started/finished by request_id instead of cross-matching.
  const parallel = projectToolCalls([
    event('p1', 'tool.requested', { tool_name: 'fs.read', arguments_hash: hash, argument_summary: 'fs.read path=out/a.md' }),
    event('p2', 'tool.decided', {
      tool_name: 'fs.read', arguments_hash: hash, decision: 'allow',
      reason_code: 'allowed_workspace_operation', argument_summary: 'fs.read path=out/a.md',
    }),
    event('p3', 'tool.requested', { tool_name: 'fs.read', arguments_hash: hash, argument_summary: 'fs.read path=out/b.md' }),
    event('p4', 'tool.decided', {
      tool_name: 'fs.read', arguments_hash: hash, decision: 'allow',
      reason_code: 'allowed_workspace_operation', argument_summary: 'fs.read path=out/b.md',
    }),
    event('p5', 'tool.started', { tool_name: 'fs.read', request_id: 'R-A' }),
    event('p6', 'tool.started', { tool_name: 'fs.read', request_id: 'R-B' }),
    event('p7', 'tool.finished', { tool_name: 'fs.read', request_id: 'R-B', duration_ms: 3, result_summary: 'B' }),
    event('p8', 'tool.finished', { tool_name: 'fs.read', request_id: 'R-A', duration_ms: 5, result_summary: 'A' }),
  ])
  assert.deepEqual(parallel.map(call => [call.status, call.resultSummary]), [
    ['succeeded', 'A'],
    ['succeeded', 'B'],
  ])
})

test('a settled approval updates the awaiting card instead of creating a second one', () => {
  const writeHash = 'b'.repeat(64)
  const events = [
    event('s1', 'tool.requested', { tool_name: 'shell.exec', arguments_hash: 'c'.repeat(64), argument_summary: 'shell.exec' }),
    event('s2', 'tool.decided', {
      tool_name: 'shell.exec', arguments_hash: 'c'.repeat(64), decision: 'deny',
      reason_code: 'invalid_arguments', argument_summary: 'shell.exec',
    }),
    event('s3', 'tool.requested', { tool_name: 'shell.exec', arguments_hash: 'd'.repeat(64), argument_summary: 'shell.exec' }),
    event('s4', 'tool.decided', {
      tool_name: 'shell.exec', arguments_hash: 'd'.repeat(64), decision: 'deny',
      reason_code: 'invalid_arguments', argument_summary: 'shell.exec',
    }),
    event('w1', 'tool.requested', {
      tool_name: 'fs.write', arguments_hash: writeHash, argument_summary: 'fs.write path=out/a.md content_bytes=7',
    }),
    event('w2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: writeHash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.md content_bytes=7',
    }),
    event('w3', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: writeHash, decision: 'allow',
      reason_code: 'approval_granted', argument_summary: 'fs.write path=out/a.md content_bytes=7',
    }),
    event('w4', 'tool.started', { tool_name: 'fs.write', request_id: 'R-W' }),
    event('w5', 'tool.finished', {
      tool_name: 'fs.write', request_id: 'R-W', duration_ms: 20, result_summary: 'tool_execution_completed',
    }),
  ]
  const calls = projectToolCalls(events, [
    approval({ arguments_hash: writeHash, status: 'Approved', decision_reason: 'approval_granted' }),
  ])
  assert.deepEqual(calls.map(call => [call.id, call.toolName, call.status]), [
    ['s1', 'shell.exec', 'denied'],
    ['s3', 'shell.exec', 'denied'],
    ['w1', 'fs.write', 'succeeded'],
  ])
  assert.equal(calls[2].approvalId, 'AP-1')
  assert.equal(calls[2].reasonCode, 'approval_granted')
  assert.equal(calls[2].durationMs, 20)
  assert.equal(calls[2].resultSummary, 'tool_execution_completed')

  const rejected = projectToolCalls([
    event('r1', 'tool.requested', { tool_name: 'fs.write', arguments_hash: writeHash, argument_summary: 'fs.write path=out/a.md' }),
    event('r2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: writeHash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.md',
    }),
    event('r3', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: writeHash, decision: 'deny',
      reason_code: 'approval_rejected', argument_summary: 'fs.write path=out/a.md',
    }),
  ], [approval({ arguments_hash: writeHash, status: 'Rejected', decision_reason: 'approval_rejected' })])
  assert.deepEqual(rejected.map(call => [call.id, call.status, call.reasonCode, call.approvalId]), [
    ['r1', 'denied', 'approval_rejected', 'AP-1'],
  ])

  const timedOut = projectToolCalls([
    event('t1', 'tool.requested', { tool_name: 'fs.write', arguments_hash: writeHash, argument_summary: 'fs.write path=out/a.md' }),
    event('t2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: writeHash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.md',
    }),
    event('t3', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: writeHash, decision: 'deny',
      reason_code: 'approval_timed_out', argument_summary: 'fs.write path=out/a.md',
    }),
  ], [approval({ arguments_hash: writeHash, status: 'Expired', decision_reason: 'approval_timed_out' })])
  assert.deepEqual(timedOut.map(call => [call.id, call.status, call.reasonCode]), [
    ['t1', 'expired', 'approval_timed_out'],
  ])

  const invalidated = projectToolCalls([
    event('i1', 'tool.requested', { tool_name: 'fs.write', arguments_hash: writeHash, argument_summary: 'fs.write path=out/a.md' }),
    event('i2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: writeHash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.md',
    }),
    event('i3', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: writeHash, decision: 'deny',
      reason_code: 'approval_invalidated', argument_summary: 'fs.write path=out/a.md',
    }),
  ], [approval({ arguments_hash: writeHash, status: 'Invalidated', decision_reason: 'approval_invalidated' })])
  assert.deepEqual(invalidated.map(call => [call.id, call.status, call.reasonCode]), [
    ['i1', 'invalidated', 'approval_invalidated'],
  ])
})

test('duplicate identical calls settle their approvals by matching approval outcome', () => {
  const events = [
    event('q1', 'tool.requested', { tool_name: 'fs.write', arguments_hash: hash, argument_summary: 'fs.write path=out/a.txt' }),
    event('q2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.txt',
    }),
    event('q3', 'tool.requested', { tool_name: 'fs.write', arguments_hash: hash, argument_summary: 'fs.write path=out/a.txt' }),
    event('q4', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.write path=out/a.txt',
    }),
    event('q5', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'deny',
      reason_code: 'approval_rejected', argument_summary: 'fs.write path=out/a.txt',
    }),
    event('q6', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'allow',
      reason_code: 'approval_granted', argument_summary: 'fs.write path=out/a.txt',
    }),
  ]
  const calls = projectToolCalls(events, [
    approval({ approval_id: 'AP-1', status: 'Approved', requested_at: 100, decision_reason: 'approval_granted' }),
    approval({ approval_id: 'AP-2', status: 'Rejected', requested_at: 300, decision_reason: 'approval_rejected' }),
  ])
  assert.deepEqual(calls.map(call => [call.id, call.approvalId, call.status, call.reasonCode]), [
    ['q1', 'AP-1', 'running', 'approval_granted'],
    ['q3', 'AP-2', 'denied', 'approval_rejected'],
  ])
})

test('adjacent identical denials collapse into one card with a repeat count', () => {
  const events = [
    event('d1', 'tool.requested', { tool_name: 'shell.exec', arguments_hash: 'c'.repeat(64), argument_summary: 'shell.exec' }),
    event('d2', 'tool.decided', {
      tool_name: 'shell.exec', arguments_hash: 'c'.repeat(64), decision: 'deny',
      reason_code: 'invalid_arguments', argument_summary: 'shell.exec',
    }),
    event('d3', 'tool.requested', { tool_name: 'shell.exec', arguments_hash: 'd'.repeat(64), argument_summary: 'shell.exec' }),
    event('d4', 'tool.decided', {
      tool_name: 'shell.exec', arguments_hash: 'd'.repeat(64), decision: 'deny',
      reason_code: 'invalid_arguments', argument_summary: 'shell.exec',
    }),
    event('w1', 'tool.requested', { tool_name: 'fs.write', arguments_hash: hash, argument_summary: 'fs.write path=out/a.md' }),
    event('w2', 'tool.decided', {
      tool_name: 'fs.write', arguments_hash: hash, decision: 'allow',
      reason_code: 'allowed_workspace_operation', argument_summary: 'fs.write path=out/a.md',
    }),
    event('w3', 'tool.started', { tool_name: 'fs.write', request_id: 'R-1' }),
    event('w4', 'tool.finished', { tool_name: 'fs.write', request_id: 'R-1', duration_ms: 5, result_summary: 'done' }),
    event('d5', 'tool.requested', { tool_name: 'shell.exec', arguments_hash: 'e'.repeat(64), argument_summary: 'shell.exec' }),
    event('d6', 'tool.decided', {
      tool_name: 'shell.exec', arguments_hash: 'e'.repeat(64), decision: 'deny',
      reason_code: 'invalid_arguments', argument_summary: 'shell.exec',
    }),
  ]
  const calls = collapseAdjacentDenials(projectToolCalls(events))
  assert.deepEqual(calls.map(call => [call.toolName, call.status, call.repeatCount]), [
    ['shell.exec', 'denied', 2],
    ['fs.write', 'succeeded', undefined],
    ['shell.exec', 'denied', undefined],
  ])
  assert.equal(calls[0].id, 'd1')

  const mixed = collapseAdjacentDenials([
    { id: 'a', executionId: 'E-1', toolName: 'shell.exec', argumentSummary: 'shell.exec', status: 'denied', reasonCode: 'invalid_arguments' },
    { id: 'b', executionId: 'E-1', toolName: 'shell.exec', argumentSummary: 'shell.exec', status: 'denied', reasonCode: 'command_not_allowed' },
    { id: 'c', executionId: 'E-1', toolName: 'shell.exec', argumentSummary: 'shell.exec', status: 'denied', reasonCode: 'invalid_arguments' },
    { id: 'd', executionId: 'E-1', toolName: 'shell.exec', argumentSummary: 'shell.exec', status: 'succeeded', reasonCode: 'invalid_arguments' },
  ])
  assert.deepEqual(mixed.map(call => [call.id, call.repeatCount]), [
    ['a', undefined], ['b', undefined], ['c', undefined], ['d', undefined],
  ])
})
