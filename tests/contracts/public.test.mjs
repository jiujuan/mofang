import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as contracts from '@mofang/contracts/public'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

const { submit, receipt, queued, unconfirmed, finished, approve, decision, transferFailed, delivered } = fixtures

const samples = [
  [contracts.submitTaskRequestSchema, submit],
  [contracts.taskReceiptSchema, receipt],
  [contracts.taskViewSchema, queued],
  [contracts.taskViewSchema, unconfirmed],
  [contracts.sessionFrameSchema, finished],
  [contracts.sessionFrameSchema, fixtures.assistantMessageStart],
  [contracts.sessionFrameSchema, fixtures.assistantAnswerDelta],
  [contracts.sessionFrameSchema, fixtures.assistantAnswerDeltaLegacy],
  [contracts.sessionFrameSchema, fixtures.assistantMessageEnd],
  [contracts.approveSchema, approve],
  [contracts.approvalDecisionSchema, decision],
  [contracts.approvalViewSchema, fixtures.approvalView],
  [contracts.approvalsListOperation.output, fixtures.approvalsList],
  [contracts.approvalGetOperation.input, fixtures.approvalGetInput],
  [contracts.approvalDecideOperation.input, fixtures.approvalDecide],
  [contracts.approvalDecideRequestSchema, fixtures.approvalDecideRequest],
  [contracts.approvalDecisionResultSchema, fixtures.approvalDecisionResult],
  [contracts.auditEntrySchema, fixtures.auditEntry],
  [contracts.auditEntrySchema, fixtures.auditEntrySystem],
  [contracts.auditListOperation.output, fixtures.auditList],
  [contracts.auditListOperation.input, fixtures.auditListInput],
  [contracts.deliveryListSchema, transferFailed],
  [contracts.deliveryListSchema, delivered],
  [contracts.deliveryListSchema, fixtures.deliveredWithAttempts],
  [contracts.deliveryAttemptSchema, fixtures.retry],
  [contracts.apiErrorSchema, fixtures.versionConflict],
  [contracts.apiErrorSchema, fixtures.accessDenied],
  [contracts.agentRunSummarySchema, fixtures.piRunSummary],
  [contracts.continueTaskRequestSchema, fixtures.continue],
  [contracts.retryTaskRequestSchema, fixtures.taskRetry],
  [contracts.retryTaskReceiptSchema, fixtures.taskRetryReceipt],
  [contracts.taskReceiptSchema, fixtures.taskRetryReceipt],
  [contracts.taskReceiptSchema, fixtures.continueReceipt],
  [contracts.taskViewSchema, fixtures.multiTurn],
  [contracts.sessionFrameSchema, fixtures.finishedWithTurn],
  [contracts.agentReleaseSchema, fixtures.agentRelease],
  [contracts.agentVersionSummarySchema, fixtures.agentVersionSummary],
  [contracts.publishAgentInputSchema, fixtures.publishAgentInput],
  [contracts.agentDraftSchema, fixtures.agentDraft],
  [contracts.publishAgentInputSchema, fixtures.publishAgentDraftInput],
  [contracts.saveAgentDraftOperation.input, fixtures.saveAgentDraftInput],
  [contracts.discardAgentDraftOperation.input, fixtures.discardAgentDraftInput],
  [contracts.agentDraftDiscardedSchema, fixtures.agentDraftDiscarded],
  [contracts.agentLifecycleInputSchema, fixtures.agentLifecycleInput],
  [contracts.agentStatusResultSchema, fixtures.agentStatusResult],
  [contracts.agentDetailSchema, fixtures.agentDetail],
  [contracts.agentListSummarySchema, fixtures.agentListSummary],
  [contracts.listAgentsOperation.output, fixtures.agentListPage],
  [contracts.catalogRuntimeOptionsSchema, fixtures.agentRuntimeOptions],
  [contracts.runtimeProfileDraftSchema, fixtures.runtimeProfileDraft],
  [contracts.saveRuntimeProfileResultSchema, fixtures.saveRuntimeProfileResult],
  [contracts.catalogRuntimeOptionsOperation.input, {}],
  [contracts.saveRuntimeProfileOperation.input, fixtures.runtimeProfileDraft],
  [contracts.attachmentLimitsSchema, fixtures.attachmentLimits],
  [contracts.inputRefSchema, fixtures.inputRef],
  [contracts.uploadInputsOperation.input, fixtures.uploadInput],
  [contracts.uploadInputsOperation.output, fixtures.uploadResult],
  [contracts.sessionMessageSchema, fixtures.sessionMessages.items[0]],
  [contracts.sessionMessagesOperation.output, fixtures.sessionMessages],
  [contracts.taskTimelineOperation.output, fixtures.taskTimeline],
  [contracts.taskContextResultSchema, fixtures.taskContext],
  [contracts.taskContextResultSchema, fixtures.taskContextV1],
  [contracts.createReviewOperation.input, fixtures.reviewInput],
  [contracts.createReviewOperation.output, fixtures.reviewRecord],
  [contracts.retryDeliveryOperation.input, fixtures.retryInput],
  [contracts.artifactProvenanceOperation.output, fixtures.provenance],
  [contracts.artifactPreviewSchema, fixtures.artifactPreview],
  [contracts.listTasksOperation.output, fixtures.taskListPage],
  [contracts.recentTasksOperation.output, fixtures.taskListPage],
  [contracts.listTasksOperation.input, fixtures.listTasksQuery],
  [contracts.recentTasksOperation.input, fixtures.recentTasksQuery],
  [contracts.listTasksOperation.input, fixtures.listTasksFilteredQuery],
  [contracts.recentTasksOperation.input, fixtures.recentTasksFilteredQuery],
  [contracts.workbenchOverviewOperation.input, fixtures.workbenchOverviewQuery],
  [contracts.workbenchOverviewOperation.output, fixtures.workbenchOverview],
  [contracts.identityCurrentSchema, fixtures.identityCurrent],
  [contracts.identityCurrentSchema, fixtures.identitySwitched],
  [contracts.switchRoleRequestSchema, fixtures.identitySwitchRole],
  [contracts.toolsListOperation.output, fixtures.toolsList],
  [contracts.toolSummarySchema, fixtures.toolsList.items[0]],
  [contracts.toolPolicyDecisionSchema, fixtures.toolPolicyDecision],
  [contracts.sessionFrameSchema, fixtures.toolRequested],
  [contracts.sessionFrameSchema, fixtures.toolDecided],
  [contracts.sessionFrameSchema, fixtures.toolStarted],
  [contracts.sessionFrameSchema, fixtures.toolFinished],
  [contracts.sessionFrameSchema, fixtures.toolFailed],
  [contracts.workspaceSchema, fixtures.workspaceLegacy],
  [contracts.workspaceSchema, fixtures.workspaceWithDirectory],
  [contracts.workspaceDirectorySchema, fixtures.workspaceDirectory],
  [contracts.createWorkspaceOperation.input, fixtures.createWorkspaceInput],
  [contracts.bindDirectoryOperation.input, fixtures.bindDirectoryInput],
  [contracts.workspaceDirectoryStateSchema, fixtures.directoryState],
  [contracts.trustDirectoryOperation.input, fixtures.trustDirectoryInput],
  [contracts.setIsolationPolicyOperation.input, fixtures.setIsolationPolicyInput],
  [contracts.workspaceDirectoryStatusSchema, fixtures.directoryStatus],
  [contracts.workspaceChangesSchema, fixtures.workspaceChanges],
  [contracts.workspaceChangesResultSchema, fixtures.workspaceChangesResult],
  [contracts.workspaceChangesOperation.input, fixtures.workspaceChangesQuery],
  [contracts.resolveWorkspaceChangesOperation.input, fixtures.resolveWorkspaceChangesInput],
  [contracts.previewWorkspaceChangesOperation.input, fixtures.previewWorkspaceChangesInput],
  [contracts.workspaceChangePreviewSchema, fixtures.workspaceChangePreview],
  [contracts.closeWorkspaceChangesRecoveryOperation.input, fixtures.closeWorkspaceChangesRecoveryInput],
  [contracts.sessionFrameSchema, fixtures.workspaceDirectoryBound],
  [contracts.sessionFrameSchema, fixtures.executionChangesReady],
  [contracts.queueWaitSchema, fixtures.directoryBusyQueueWait],
  [contracts.runtimeOverviewResultSchema, fixtures.runtimeOverview],
  [contracts.runtimeOverviewOperation.input, {}],
  [contracts.runtimeReprobeOperation.input, {}],
  [contracts.runtimeReprobeResultSchema, fixtures.runtimeReprobe],
  [contracts.runtimeReprobeResultSchema, fixtures.runtimeReprobeFailed],
]

test('v1 readers preserve each known field of the fixture families', () => {
  for (const [schema, sample] of samples) assert.deepEqual(schema.parse(sample), sample)
  assert.equal(contracts.platformStatusSchema, contracts.platformStatus)
  assert.equal('workerHello' in contracts, false)
  assert.equal('hostMessage' in contracts, false)
})

test('task view exposes the bound agent id while older hosts may omit it', () => {
  assert.equal(queued.agent_id, 'table')
  const old = { ...queued }
  delete old.agent_id
  assert.deepEqual(contracts.taskViewSchema.parse(old), old)
  assert.equal(contracts.taskViewSchema.safeParse({ ...queued, agent_id: '' }).success, false)
})

test('approval decisions bind the exact revision and hash without accepting raw arguments', () => {
  const input = fixtures.approvalDecide
  assert.equal(contracts.approvalDecideOperation.input.safeParse({ ...input, expected_revision: 0 }).success, false)
  assert.equal(contracts.approvalDecideOperation.input.safeParse({ ...input, decision: 'maybe' }).success, false)
  assert.equal(contracts.approvalDecideOperation.input.safeParse({ ...input, arguments_hash: 'x'.repeat(64) }).success, false)
  assert.equal(contracts.approvalDecideOperation.input.safeParse({ ...input, arguments: { path: 'x' } }).success, false)
  assert.equal(contracts.approvalViewSchema.safeParse({ ...fixtures.approvalView, argument_summary: 'token=secret' }).success, true)
  assert.equal(contracts.approvalViewSchema.safeParse({ ...fixtures.approvalView, arguments: { path: 'x' } }).success, false)
  // Decision inputs need the reviewed argument hash and selected level; malformed values fail closed.
  assert.equal(contracts.approvalViewSchema.safeParse({ ...fixtures.approvalView, arguments_hash: 'short' }).success, false)
  assert.equal(contracts.approvalViewSchema.safeParse({ ...fixtures.approvalView, approval_level: 'sometimes' }).success, false)
  assert.equal(contracts.approvalViewSchema.safeParse({ ...fixtures.approvalView, task_title: 'x'.repeat(201) }).success, false)
  assert.equal(contracts.auditEntrySchema.safeParse({ ...fixtures.auditEntry, content: 'body' }).success, false)
})

test('action blockers are optional, accept known codes and reject unknown ones', () => {
  assert.deepEqual(contracts.taskActionBlockersSchema.parse({ continue: 'pending_confirmation', retry: 'delivered' }),
    { continue: 'pending_confirmation', retry: 'delivered' })
  assert.deepEqual(contracts.taskActionBlockersSchema.parse({}), {})
  assert.equal(contracts.taskActionBlockersSchema.safeParse({ retry: 'bogus' }).success, false)
  assert.equal(contracts.taskActionBlockersSchema.safeParse({ continue: 'delivered' }).success, false)
  // A receipt without blockers stays readable for older hosts.
  const old = { ...receipt }
  delete old.action_blockers
  assert.deepEqual(contracts.taskReceiptSchema.parse(old), old)
})

test('Pi run summary keeps old readers compatible and rejects route overrides', () => {
  const { providers, environment, ...old } = fixtures.piRunSummary
  assert.ok(providers.length && environment.gateway)
  assert.deepEqual(contracts.agentRunSummarySchema.parse(old), old)
  const [candidate, bracketed] = old.model_candidates
  for (const route of ['auto/agnes-2.5-flash', 'agnes/agnes-2.5-flash']) {
    const forged = { ...candidate, selection: { ...candidate.selection, route } }
    assert.equal(contracts.agentRunSummarySchema.safeParse({ ...old, model_candidates: [forged] }).success, false)
  }
  assert.deepEqual(contracts.modelCandidateSchema.parse(bracketed), bracketed)
  for (const model of ['deepseek-v4-pro[1M]?', 'deepseek-v4-pro[1M]/extra']) {
    const forged = { ...bracketed, selection: { ...bracketed.selection, model, route: 'deepseek/' + model } }
    assert.equal(contracts.agentRunSummarySchema.safeParse({ ...old, model_candidates: [forged] }).success, false)
  }
})

test('submit rejects identity overrides, invalid inputs, other operations and incompatible versions', () => {
  for (const extra of [{ actor_id: 'U-1' }, { operation: 'tasks.cancel' }, { schema_version: 2 }, { idempotency_key: '' }]) {
    assert.equal(contracts.submitTaskRequestSchema.safeParse({ ...submit, ...extra }).success, false)
  }
  for (const extra of [{ goal: '   ' }, { owner_id: 'U-1' }, { input_refs: ['C:/report.csv'] }, { expected_agent_version_id: null }]) {
    assert.equal(contracts.submitTaskSchema.safeParse({ ...submit.input, ...extra }).success, false)
  }
  const resend = contracts.submitTaskRequestSchema.parse({ ...submit, request_id: 'req-17-2' })
  assert.notEqual(resend.request_id, submit.request_id)
  assert.equal(resend.idempotency_key, submit.idempotency_key)
  assert.deepEqual(resend.input, submit.input)
})

test('IPC envelopes distinguish successful acceptance from a denied request', () => {
  const ids = { request_id: submit.request_id, trace_id: 'trace-17' }
  const ok = { ...ids, ok: true, data: receipt }
  const denied = { ...ids, ok: false, error: fixtures.accessDenied }
  assert.deepEqual(contracts.submitTaskResponseSchema.parse(ok), ok)
  assert.deepEqual(contracts.submitTaskResponseSchema.parse(denied), denied)
  assert.equal(contracts.submitTaskResponseSchema.safeParse({ ...ok, error: denied.error }).success, false)
  assert.equal(contracts.apiErrorSchema.safeParse({ ...denied.error, code: '' }).success, false)
  assert.deepEqual(contracts.apiErrorSchema.parse({ ...denied.error, stack: 'private' }), denied.error)
})

test('tasks.continue keeps the original task and session, expected turn, and rejects client overrides', () => {
  const sample = fixtures.continue
  assert.equal(sample.operation, 'tasks.continue')
  assert.deepEqual(contracts.continueTaskRequestSchema.parse(sample), sample)
  assert.deepEqual(contracts.continueTaskSchema.parse(sample.input), sample.input)
  const { artifact_refs: artifacts, ...minimal } = sample.input
  assert.ok(Array.isArray(artifacts))
  assert.deepEqual(contracts.continueTaskSchema.parse(minimal), minimal)
  for (const extra of [
    { actor_id: 'U-1' }, { owner_id: 'U-1' }, { workspace_id: 'W-3' }, { operation: 'tasks.submit' },
    { schema_version: 2 }, { idempotency_key: '' }, { request_id: ' ' },
  ]) {
    assert.equal(contracts.continueTaskRequestSchema.safeParse({ ...sample, ...extra }).success, false)
  }
  for (const bad of [
    { task_id: undefined }, { session_id: undefined }, { expected_turn_id: undefined }, { message: undefined },
    { message: '   ' }, { message: '' }, { input_refs: undefined }, { input_refs: ['C:/report.csv'] },
    { input_refs: ['a', 'b/../c'] }, { artifact_refs: ['/host/result.md'] }, { artifact_refs: ['a:b'] },
    { actor_id: 'U-1' }, { owner_id: 'U-1' }, { workspace_id: 'W-3' }, { private_field: true },
  ]) {
    assert.equal(contracts.continueTaskSchema.safeParse({ ...sample.input, ...bad }).success, false)
  }
  assert.equal(contracts.submitTaskRequestSchema.safeParse(sample).success, false)
  assert.equal(contracts.continueTaskRequestSchema.safeParse(fixtures.submit).success, false)
})

test('turn receipts, task summaries and events extend v1 while old samples stay readable', () => {
  const { receipt, queued, finished, continueReceipt, multiTurn, finishedWithTurn } = fixtures
  assert.equal(Object.hasOwn(receipt, 'turn_id'), false)
  assert.deepEqual(contracts.taskReceiptSchema.parse(receipt), receipt)
  assert.equal(Object.hasOwn(queued, 'turn_summaries'), false)
  assert.deepEqual(contracts.taskViewSchema.parse(queued), queued)
  assert.equal(Object.hasOwn(finished.event, 'turn_id'), false)
  assert.deepEqual(contracts.sessionFrameSchema.parse(finished), finished)

  assert.equal(continueReceipt.turn_id, 'U-2')
  assert.equal(continueReceipt.turn_no, 2)
  assert.deepEqual(contracts.taskReceiptSchema.parse(continueReceipt), continueReceipt)
  assert.deepEqual(contracts.taskViewSchema.parse(multiTurn).turn_summaries, multiTurn.turn_summaries)
  assert.deepEqual(contracts.sessionFrameSchema.parse(finishedWithTurn), finishedWithTurn)
  const emptyTurn = { turn_id: 'U-3', turn_no: 3, status: 'pending', execution_id: null, created_at: '2026-12-14T02:30:00Z' }
  assert.deepEqual(contracts.turnSummarySchema.parse(emptyTurn), emptyTurn)
  for (const patch of [
    { turn_id: undefined }, { turn_no: 0 }, { turn_no: 1.5 }, { status: 'unknown' },
    { execution_id: undefined }, { created_at: 'tomorrow' },
  ]) {
    assert.equal(contracts.turnSummarySchema.safeParse({ ...emptyTurn, ...patch }).success, false)
  }
  for (const patch of [
    { turn_id: '' }, { turn_no: 0 }, { turn_summaries: [{ ...emptyTurn, status: 'unknown' }] },
    { turn_summaries: 'none' },
  ]) {
    assert.equal(contracts.taskViewSchema.safeParse({ ...multiTurn, ...patch }).success, false)
  }
  assert.equal(contracts.taskReceiptSchema.safeParse({ ...continueReceipt, turn_id: '' }).success, false)
  assert.equal(contracts.taskReceiptSchema.safeParse({ ...continueReceipt, turn_no: 0 }).success, false)
  assert.equal(contracts.sessionFrameSchema.safeParse({ ...finishedWithTurn, event: { ...finishedWithTurn.event, turn_id: '' } }).success, false)
})

test('a v1 reader drops extra fields but rejects missing or invalid snapshot data', () => {
  const future = { ...queued, new_hint: true, event_cursor: { ...queued.event_cursor, extra: 1 } }
  assert.deepEqual(contracts.taskViewSchema.parse(future), queued)
  assert.equal(contracts.taskViewSchema.safeParse(receipt).success, false)
  assert.equal(contracts.taskViewSchema.safeParse({ ...queued, revision: 0 }).success, false)
  assert.equal(contracts.taskViewSchema.safeParse({ ...queued, execution_state: 'Ready' }).success, false)
  assert.equal(contracts.taskViewSchema.parse(unconfirmed).task_result, 'pending')
})

test('queue wait in task details and list items is optional and has a reason, scope and deadline', () => {
  const { queue_wait: wait, ...old } = queued
  const detail = contracts.taskViewSchema
  const list = contracts.listTasksOperation.output
  const page = task => ({ items: [task], next_cursor: null })
  assert.deepEqual(detail.parse(old), old)
  assert.equal(list.parse(page(old)).items[0].queue_wait, undefined)
  assert.deepEqual(list.parse(page(queued)).items[0].queue_wait, wait)
  for (const patch of [{ reason: 'permission_denied' }, { scope: 'global' }, { cooldown_until: null }, { cooldown_until: 'soon' }]) {
    const task = { ...old, queue_wait: { ...wait, ...patch } }
    assert.equal(detail.safeParse(task).success, false)
    assert.equal(list.safeParse(page(task)).success, false)
  }
  // Directory admission waits are a separate additive variant with no cooldown deadline.
  const directoryWait = { reason: 'directory_busy', scope: 'directory' }
  assert.deepEqual(detail.parse({ ...old, queue_wait: directoryWait }).queue_wait, directoryWait)
  assert.deepEqual(list.parse(page({ ...old, queue_wait: directoryWait })).items[0].queue_wait, directoryWait)
  for (const bad of [
    { reason: 'directory_busy' },
    { reason: 'directory_busy', scope: 'route' },
    { reason: 'directory_busy', scope: 'directory', cooldown_until: wait.cooldown_until },
    { reason: 'rate_limited', scope: 'directory', cooldown_until: wait.cooldown_until },
  ]) {
    const task = { ...old, queue_wait: bad }
    assert.equal(detail.safeParse(task).success, false, JSON.stringify(bad))
    assert.equal(list.safeParse(page(task)).success, false, JSON.stringify(bad))
  }
})

test('task list items expose optional turn summaries without requiring them for older readers', () => {
  const { turn_summaries: turns, ...withoutTurns } = fixtures.taskListPage.items[0]
  const page = item => ({ items: [item], next_cursor: null })
  const list = contracts.listTasksOperation.output
  const recent = contracts.recentTasksOperation.output
  assert.equal(list.parse(page(withoutTurns)).items[0].turn_summaries, undefined)
  assert.deepEqual(list.parse(page(withoutTurns)).items[0], withoutTurns)
  assert.deepEqual(list.parse(page(fixtures.taskListPage.items[0])).items[0].turn_summaries, turns)
  assert.deepEqual(recent.parse(page(fixtures.taskListPage.items[0])).items[0].turn_summaries, turns)
  for (const patch of [
    { turn_summaries: [{ ...turns[0], status: 'unknown' }] },
    { turn_summaries: [{ ...turns[0], turn_no: 0 }] },
    { turn_summaries: 'none' },
  ]) {
    assert.equal(list.safeParse(page({ ...withoutTurns, ...patch })).success, false)
  }
})

test('task search query is bounded and safe, and total stays optional for older readers', () => {
  const list = contracts.listTasksOperation.input
  const recent = contracts.recentTasksOperation.input
  assert.deepEqual(list.parse(fixtures.listTasksQuery), fixtures.listTasksQuery)
  assert.deepEqual(recent.parse(fixtures.recentTasksQuery), fixtures.recentTasksQuery)
  assert.deepEqual(list.parse({ workspace_id: 'W-3' }), { workspace_id: 'W-3' })
  assert.deepEqual(recent.parse({}), {})
  for (const query of ['表格', 'T-17', '研究助手', 'a_b.c-1', 'report 2026', '  trim me  ']) {
    assert.equal(list.safeParse({ workspace_id: 'W-3', query }).success, true)
  }
  for (const query of ['', '   ', 'x'.repeat(65), '100%', 'a\\b', 'a/b', 'a:b', 'a*b', '<script>', 'a\nb', 'a;b']) {
    assert.equal(list.safeParse({ workspace_id: 'W-3', query }).success, false, query)
    assert.equal(recent.safeParse({ query }).success, false, query)
  }
  assert.equal(list.safeParse({ workspace_id: 'W-3', query: 'ok', extra: 1 }).success, false)

  const page = { items: [], next_cursor: null }
  assert.deepEqual(contracts.taskListPageSchema.parse(page), page)
  assert.equal(contracts.taskListPageSchema.safeParse({ ...page, total: -1 }).success, false)
  assert.equal(contracts.taskListPageSchema.safeParse({ ...page, total: 1.5 }).success, false)
  assert.deepEqual(contracts.taskListPageSchema.parse({ ...page, total: 12 }).total, 12)
})

test('stream frames reject unknown versions, unknown events and reversed gaps', () => {
  const schema = contracts.sessionFrameSchema
  for (const extra of [{ event_version: 2 }, { event_type: 'new.event' }, { sequence: 0 }, { payload: {} }]) {
    assert.equal(schema.safeParse({ ...finished, event: { ...finished.event, ...extra } }).success, false)
  }
  const gap = { kind: 'gap', from_sequence: 2, to_sequence: 39, reason: 'expired', snapshot: unconfirmed }
  for (const frame of [gap, { kind: 'snapshot', snapshot: queued }, { kind: 'heartbeat' }, { kind: 'access_revoked', reason: 'revoked' }]) {
    assert.deepEqual(schema.parse(frame), frame)
  }
  assert.equal(schema.safeParse({ ...gap, from_sequence: 40 }).success, false)
  assert.equal(schema.safeParse({ kind: 'access_revoked', reason: 'revoked', snapshot: queued }).success, false)
})

test('approval checks the digest and revision, without granting permission to modify arguments', () => {
  assert.equal(contracts.approveSchema.safeParse({ ...approve, arguments_hash: 'invalid' }).success, false)
  assert.equal(contracts.approveSchema.safeParse({ ...approve, expected_revision: 0 }).success, false)
  assert.equal(contracts.approveSchema.safeParse({ ...approve, arguments: {} }).success, false)
  assert.equal(contracts.rejectSchema.safeParse(approve).success, false)
  assert.equal(contracts.rejectSchema.safeParse({ ...approve, reason: 'denied' }).success, true)
  assert.equal(contracts.approvalDecisionSchema.parse(decision).effect, 'NotSent')
})

test('retransmission keeps the original execution and excludes private storage fields', () => {
  const item = transferFailed.items[0]
  const retry = contracts.retryDeliverySchema.parse({ item_id: item.item_id, failed_attempt_id: item.last_attempt_id })
  assert.equal(retry.failed_attempt_id, fixtures.retry.retry_of)
  assert.equal(transferFailed.execution_id, delivered.execution_id)
  assert.equal(delivered.execution_state, 'Failed')
  assert.equal(delivered.task_result, 'delivered')
  const artifact = delivered.items[0].artifacts[0]
  assert.deepEqual(contracts.artifactSchema.parse({ ...artifact, object_ref: 'private' }), artifact)
  assert.equal(contracts.artifactSchema.safeParse({ ...artifact, size_bytes: -1 }).success, false)
  assert.equal(contracts.deliveryListSchema.safeParse({ ...delivered, items: [artifact] }).success, false)
})

test('per-turn deliveries keep every attempt alongside the latest attempt fields', () => {
  const { deliveredWithAttempts, delivered, transferFailed } = fixtures
  assert.deepEqual(contracts.deliveryListSchema.parse(deliveredWithAttempts), deliveredWithAttempts)
  const [turn] = deliveredWithAttempts.turns
  assert.equal(turn.attempt_no, 2)
  assert.deepEqual(turn.attempts.map(attempt => [attempt.attempt_no, attempt.execution_id]), [[1, 'E-17'], [2, 'E-18']])
  assert.deepEqual(turn.attempts[0].items[0].allowed_actions, ['retry_delivery'])
  assert.equal(turn.attempts[1].items[0].artifacts[0].execution_id, 'E-18')
  // Older samples without attempt fields stay readable and unchanged.
  assert.equal(contracts.deliveryTurnSchema.parse(delivered.turns[0]).attempts, undefined)
  assert.equal(contracts.deliveryTurnSchema.parse(transferFailed.turns[0]).attempt_no, undefined)
  for (const bad of [
    { attempts: [{ ...turn.attempts[0], attempt_no: 0 }] },
    { attempts: [{ ...turn.attempts[0], execution_id: '' }] },
    { attempts: [{ ...turn.attempts[0], items: undefined }] },
    { attempt_no: 0 },
  ]) {
    assert.equal(contracts.deliveryTurnSchema.safeParse({ ...turn, ...bad }).success, false)
  }
})

test('tasks.context projects a strict source whitelist and keeps v1 snapshots minimal', () => {
  const { taskContext, taskContextV1 } = fixtures
  const [turn] = taskContext.turns
  assert.equal(turn.schema_version, 2)
  assert.equal(turn.input_refs[0].authorization_conclusion, 'allowed')
  assert.equal(turn.authorization.basis, 'local_session')
  assert.equal('native_session_id' in turn.native_bindings[0], false)
  assert.equal(contracts.taskContextOperation.name, 'tasks.context')
  assert.equal(contracts.taskContextOperation.kind, 'query')
  assert.equal(contracts.taskContextOperation.idempotency, 'none')
  assert.deepEqual(contracts.taskContextInputSchema.parse({ task_id: 'T-17', turn_id: 'U-2' }), { task_id: 'T-17', turn_id: 'U-2' })
  assert.deepEqual(contracts.taskContextInputSchema.parse({ task_id: 'T-17', execution_id: 'E-17' }), { task_id: 'T-17', execution_id: 'E-17' })
  const minimal = contracts.taskContextResultSchema.parse(taskContextV1)
  assert.equal(minimal.turns[0].schema_version, 1)
  assert.equal(minimal.turns[0].authorization, null)
  assert.deepEqual(minimal.turns[0].history_messages, [])
  assert.deepEqual(minimal.turns[0].input_refs, [])
  assert.deepEqual(minimal.turns[0].artifact_refs, [])
  for (const bad of [
    { turns: [{ ...turn, content: 'private body' }] },
    { turns: [{ ...turn, schema_version: 3 }] },
    { turns: [{ ...turn, snapshot_digest: 'short' }] },
    { turns: [{ ...turn, input_refs: [{ ...turn.input_refs[0], authorization_conclusion: 'denied' }] }] },
    { turns: [{ ...turn, authorization: { ...turn.authorization, actor_id: 'U-1' } }] },
    { turns: [{ ...turn, native_bindings: [{ ...turn.native_bindings[0], native_session_id: 'native-A' }] }] },
    { turns: 'none' },
  ]) {
    assert.equal(contracts.taskContextResultSchema.safeParse(bad).success, false)
  }
  for (const bad of [{ task_id: 'T-17', owner_id: 'U-2' }, { task_id: '' }, { task_id: 'T-17', turn_id: 'U 1' }]) {
    assert.equal(contracts.taskContextInputSchema.safeParse(bad).success, false)
  }
  assert.equal(contracts.taskContextQuerySchema.safeParse({ turn_id: 'U-2', execution_id: 'E-17' }).success, true)
  assert.equal(contracts.taskContextQuerySchema.safeParse({ task_id: 'T-17' }).success, false)
  assert.equal(contracts.taskContextHttp.method, 'GET')
  assert.equal(contracts.taskContextHttp.path, '/api/v1/tasks/:task_id/context')
  assert.equal(contracts.taskContextHttp.successStatus, 200)
})

test('retried turns carry the attempt number on receipts, events and timeline projections', () => {
  const { taskRetryReceipt, taskTimeline } = fixtures
  assert.equal(taskRetryReceipt.attempt_no, 2)
  assert.equal(contracts.taskReceiptSchema.safeParse({ ...taskRetryReceipt, attempt_no: 0 }).success, false)
  const retried = {
    ...taskTimeline.turns[0],
    attempt_no: 2,
    progress: [{
      ...taskTimeline.turns[0].progress[0],
      attempt_no: 2,
      event_type: 'task.retried',
      payload: { attempt_no: 2, previous_execution_id: 'E-17', execution_state: 'Queued' },
    }],
  }
  const parsed = contracts.turnTimelineSchema.parse(retried)
  assert.equal(parsed.attempt_no, 2)
  assert.equal(parsed.progress[0].attempt_no, 2)
  // Old samples without attempt_no remain readable, and attempts must be positive.
  assert.deepEqual(contracts.taskTimelineOperation.output.parse(taskTimeline), taskTimeline)
  assert.equal(contracts.turnTimelineSchema.safeParse({ ...retried, attempt_no: 0 }).success, false)
  const forged = { ...retried, progress: [{ ...retried.progress[0], attempt_no: 0 }] }
  assert.equal(contracts.turnTimelineSchema.safeParse(forged).success, false)
})

test('assistant stream events carry bounded deltas and remain ordinary session frames', () => {
  const frame = (event_type, payload) => ({ ...finished, event: { ...finished.event, event_type, payload } })
  for (const [event_type, payload] of [['assistant.thinking', { delta: '先分析问题。' }], ['assistant.answer', { delta: '# 标题\n\n正文' }]]) {
    const sample = frame(event_type, payload)
    assert.deepEqual(contracts.sessionFrameSchema.parse(sample), sample)
    const withId = frame(event_type, { ...payload, message_id: 'E-17-m1' })
    assert.deepEqual(contracts.sessionFrameSchema.parse(withId), withId)
    for (const bad of [{ delta: '' }, { delta: 'x'.repeat(4097) }, {}, { message_id: 'bad id' }, { delta: '正文', message_id: '' }]) {
      assert.equal(contracts.sessionFrameSchema.safeParse(frame(event_type, bad)).success, false)
    }
  }
  for (const event_type of ['assistant.message.start', 'assistant.message.end']) {
    const sample = frame(event_type, { message_id: 'E-17-m1', channel: 'answer' })
    assert.deepEqual(contracts.sessionFrameSchema.parse(sample), sample)
    for (const bad of [
      {}, { message_id: 'E-17-m1' }, { channel: 'answer' }, { message_id: 'bad id', channel: 'answer' },
      { message_id: 'E-17-m1', channel: 'tool' }, { message_id: 'E-17-m1', channel: 'answer', delta: '正文' },
    ]) {
      assert.equal(contracts.sessionFrameSchema.safeParse(frame(event_type, bad)).success, false)
    }
  }
})

test('tool lifecycle events carry only hashes, summaries and decisions', () => {
  const frame = (event_type, payload) => ({ ...finished, event: { ...finished.event, event_type, payload } })
  const hash = 'a'.repeat(64)
  const started = ['tool.started', { tool_name: 'fs.read', request_id: 'request-1' }]
  const finishedTool = ['tool.finished', { tool_name: 'fs.read', request_id: 'request-1', result_summary: 'completed' }]
  const failedTool = ['tool.failed', { tool_name: 'fs.read', request_id: 'request-1', error_summary: 'failed' }]
  for (const [event_type, payload] of [
    ['tool.requested', { tool_name: 'fs.read', arguments_hash: hash, argument_summary: 'fs.read path=out/note.md' }],
    ['tool.decided', { tool_name: 'fs.read', arguments_hash: hash, decision: 'require_approval',
      reason_code: 'approval_required', argument_summary: 'fs.read path=out/note.md' }],
    ['tool.decided', { tool_name: 'fs.read', arguments_hash: hash, decision: 'deny',
      reason_code: 'approval_timed_out', argument_summary: 'fs.read' }],
    ['tool.decided', { tool_name: 'fs.read', arguments_hash: hash, decision: 'deny',
      reason_code: 'execution_stopped', argument_summary: 'fs.read' }],
    ['tool.decided', { tool_name: 'fs.read', arguments_hash: hash, decision: 'deny',
      reason_code: 'worker_disconnected', argument_summary: 'fs.read' }],
    started, finishedTool, failedTool,
  ]) {
    const sample = frame(event_type, payload)
    assert.deepEqual(contracts.sessionFrameSchema.parse(sample), sample)
  }
  for (const [event_type, bad] of [
    ['tool.requested', { tool_name: 'fs.read', arguments_hash: 'short', argument_summary: 'fs.read' }],
    ['tool.decided', { tool_name: 'fs.read', arguments_hash: hash, decision: 'allow',
      reason_code: 'approval_timed_out', argument_summary: 'x'.repeat(1025) }],
    ['tool.decided', { tool_name: 'fs.read', arguments_hash: hash, decision: 'ask',
      reason_code: 'default_deny', argument_summary: 'fs.read' }],
    ['tool.started', { tool_name: 'fs.read' }],
    ['tool.finished', { tool_name: 'fs.read', request_id: 'request-1' }],
    ['tool.finished', { tool_name: 'fs.read', request_id: 'request-1', duration_ms: -1, result_summary: 'completed' }],
    ['tool.failed', { tool_name: 'fs.read', request_id: 'request-1', error_summary: 'x'.repeat(513) }],
  ]) {
    assert.equal(contracts.sessionFrameSchema.safeParse(frame(event_type, bad)).success, false,
      event_type + ' ' + JSON.stringify(bad))
  }
})


test('agent releases expose locked profile, model policy and delivery list with strict validation', () => {
  const sample = fixtures.agentRelease
  assert.equal(contracts.publishAgentOperation.name, 'agents.publish')
  assert.equal(contracts.publishAgentOperation.kind, 'command')
  assert.equal(contracts.publishAgentOperation.idempotency, 'required')
  assert.equal(contracts.getAgentOperation.name, 'agents.get')
  assert.equal(contracts.listAgentVersionsOperation.name, 'agents.versions')
  assert.deepEqual(contracts.publishAgentOperation.input.parse(fixtures.publishAgentInput), fixtures.publishAgentInput)
  for (const extra of [
    { runtime: 'codex' }, { profile: sample.profile }, { owner_id: 'U-1' }, { delivery_spec: [{ key: 'result', name: 'result.md' }] },
  ]) {
    assert.equal(contracts.publishAgentOperation.input.safeParse({ ...fixtures.publishAgentInput, ...extra }).success, false)
  }
  assert.equal(contracts.agentReleaseSchema.safeParse({ ...sample, runtime: 'codex' }).success, false)
  const mismatch = {
    ...sample,
    model_policy: {
      ...sample.model_policy,
      candidates: [{ ...sample.model_policy.candidates[0], selection: { ...sample.model_policy.candidates[0].selection, route: 'other/deepseek-flash' } }],
    },
  }
  assert.equal(contracts.agentReleaseSchema.safeParse(mismatch).success, false)
  assert.equal(contracts.agentReleaseSchema.safeParse({
    ...sample,
    model_policy: { ...sample.model_policy, default_binding_id: 'missing' },
  }).success, false)
  assert.equal(contracts.agentReleaseSchema.safeParse({
    ...sample,
    delivery_spec: [...sample.delivery_spec, ...sample.delivery_spec],
  }).success, false)
  assert.equal(contracts.agentReleaseSchema.safeParse({
    ...sample,
    delivery_spec: [{ ...sample.delivery_spec[0], required: false }],
  }).success, false)
  assert.equal(contracts.getAgentOperation.output, contracts.agentDetailSchema)
  assert.equal(contracts.publishAgentOperation.output, contracts.agentReleaseSchema)
  assert.equal(contracts.listAgentVersionsOperation.input.safeParse({ agent_id: 'researcher', limit: 2, cursor: 'research-v2' }).success, true)
  assert.equal(contracts.listAgentVersionsOperation.input.safeParse({ agent_id: 'researcher', limit: 0 }).success, false)
})

test('agent drafts, lifecycle, details and list projections keep strict inputs and stable vocabulary', () => {
  assert.equal(contracts.saveAgentDraftOperation.name, 'agents.saveDraft')
  assert.equal(contracts.saveAgentDraftOperation.kind, 'command')
  assert.equal(contracts.saveAgentDraftOperation.idempotency, 'required')
  assert.equal(contracts.discardAgentDraftOperation.name, 'agents.discardDraft')
  assert.equal(contracts.disableAgentOperation.name, 'agents.disable')
  assert.equal(contracts.enableAgentOperation.name, 'agents.enable')
  assert.equal(contracts.listAgentVersionsOperation.kind, 'query')
  assert.deepEqual(contracts.getAgentOperation.output.parse(fixtures.agentDetail), fixtures.agentDetail)
  assert.deepEqual(contracts.agentListSummarySchema.parse(fixtures.agentListSummary), fixtures.agentListSummary)
  assert.deepEqual(contracts.listAgentsOperation.output.parse(fixtures.agentListPage), fixtures.agentListPage)

  // Incomplete drafts accept empty text, missing references and an empty delivery list.
  const incomplete = {
    ...fixtures.saveAgentDraftInput, draft_id: undefined, agent_id: undefined, expected_revision: 0,
    name: '', responsibility: '', instructions: '', profile_version_id: null, model_policy_version_id: null,
    delivery_spec: [],
  }
  delete incomplete.draft_id
  delete incomplete.agent_id
  const parsedDraft = contracts.saveAgentDraftOperation.input.parse(incomplete)
  assert.equal(parsedDraft.expected_revision, 0)
  assert.equal(parsedDraft.profile_version_id, null)
  const draftWithMissing = {
    ...fixtures.agentDraft, name: '', responsibility: '', instructions: '',
    profile_version_id: null, model_policy_version_id: null, delivery_spec: [],
    missing_fields: ['name', 'responsibility', 'instructions', 'profile_version_id', 'model_policy_version_id', 'delivery_spec'],
  }
  assert.deepEqual(contracts.agentDraftSchema.parse(draftWithMissing).missing_fields, draftWithMissing.missing_fields)
  for (const bad of [
    { ...fixtures.saveAgentDraftInput, expected_revision: -1 },
    { ...fixtures.saveAgentDraftInput, expected_revision: 1.5 },
    { ...fixtures.saveAgentDraftInput, profile_version_id: undefined },
    { ...fixtures.saveAgentDraftInput, delivery_spec: undefined },
    { ...fixtures.saveAgentDraftInput, owner_id: 'U-1' },
  ]) {
    assert.equal(contracts.saveAgentDraftOperation.input.safeParse(bad).success, false)
  }
  for (const bad of [
    { ...fixtures.agentDraft, missing_fields: ['unknown'] },
    { ...fixtures.agentDraft, missing_fields: undefined },
    { ...fixtures.agentDraft, revision: 0 },
    { ...fixtures.agentDraft, delivery_spec: Array.from({ length: 33 }, (_, index) => ({ key: 'k' + index, name: 'n.md', required: true })) },
  ]) {
    assert.equal(contracts.agentDraftSchema.safeParse(bad).success, false)
  }
  assert.deepEqual(contracts.discardAgentDraftOperation.input.parse(fixtures.discardAgentDraftInput), fixtures.discardAgentDraftInput)
  assert.equal(contracts.discardAgentDraftOperation.input.safeParse({ ...fixtures.discardAgentDraftInput, expected_revision: 0 }).success, false)

  // Draft publication only carries the draft identity and expected revision; direct publish keeps its required core.
  assert.deepEqual(contracts.publishAgentOperation.input.parse(fixtures.publishAgentDraftInput), fixtures.publishAgentDraftInput)
  for (const bad of [
    { ...fixtures.publishAgentDraftInput, agent_id: 'researcher' },
    { ...fixtures.publishAgentDraftInput, name: '混合输入' },
    { ...fixtures.publishAgentDraftInput, expected_revision: 0 },
    { ...fixtures.publishAgentDraftInput, expected_revision: undefined },
    { ...fixtures.publishAgentInput, profile_version_id: undefined },
    { ...fixtures.publishAgentInput, delivery_spec: undefined },
    { ...fixtures.publishAgentInput, draft_id: 'draft-1', expected_revision: 1 },
  ]) {
    assert.equal(contracts.publishAgentOperation.input.safeParse(bad).success, false)
  }
  const directWithText = contracts.publishAgentOperation.input.parse({
    ...fixtures.publishAgentInput, responsibility: '研究资料', instructions: '先列要点', expected_revision: 2,
  })
  assert.equal(directWithText.responsibility, '研究资料')

  assert.deepEqual(contracts.agentLifecycleInputSchema.parse(fixtures.agentLifecycleInput), fixtures.agentLifecycleInput)
  assert.equal(contracts.agentLifecycleInputSchema.safeParse({ ...fixtures.agentLifecycleInput, expected_revision: 0 }).success, false)
  assert.deepEqual(contracts.agentStatusResultSchema.parse(fixtures.agentStatusResult), fixtures.agentStatusResult)
  for (const bad of [
    { ...fixtures.agentStatusResult, status: 'draft' },
    { ...fixtures.agentStatusResult, disabled_at: null },
    { ...fixtures.agentStatusResult, revision: 0 },
  ]) {
    assert.equal(contracts.agentStatusResultSchema.safeParse(bad).success, false)
  }
  const enabled = { ...fixtures.agentStatusResult, status: 'active', disabled_at: null }
  assert.deepEqual(contracts.agentStatusResultSchema.parse(enabled), enabled)

  // Detail may omit requested_version, while current_version and draft are explicitly nullable.
  assert.deepEqual(
    contracts.agentDetailSchema.parse({ ...fixtures.agentDetail, requested_version: fixtures.agentRelease }).requested_version,
    fixtures.agentRelease,
  )
  assert.equal(contracts.agentDetailSchema.parse(fixtures.agentDetail).requested_version, undefined)
  assert.equal(contracts.agentDetailSchema.safeParse({ ...fixtures.agentDetail, status: 'archived' }).success, false)
  assert.equal(contracts.agentDetailSchema.safeParse({ ...fixtures.agentDetail, current_version: undefined }).success, false)

  assert.equal(contracts.listAgentsOperation.input.parse({}).status, undefined)
  assert.equal(contracts.listAgentsOperation.input.parse({ status: 'disabled', limit: 10 }).status, 'disabled')
  assert.equal(contracts.listAgentsOperation.input.safeParse({ status: 'archived' }).success, false)
  assert.equal(contracts.listAgentsOperation.input.safeParse({ status: 'active', extra: true }).success, false)
  for (const code of ['AGENT_DISABLED', 'AGENT_READONLY', 'AGENT_DRAFT_CONFLICT', 'AGENT_NOT_PUBLISHED']) {
    assert.ok(contracts.operationErrorCodes.includes(code), code)
    assert.equal(contracts.operationHttpStatus[code], 409, code)
  }
})

test('delivery manifests, provenance and retry keep per-turn isolation and strict inputs', () => {
  const list = contracts.deliveryListSchema.parse(delivered)
  assert.equal(list.turn_id, 'U-17')
  assert.equal(list.turns.length, 1)
  assert.equal(list.turns[0].items[0].artifacts[0].context_snapshot_id, 'SN-CTX-17')
  const artifact = list.items[0].artifacts[0]
  for (const missing of ['turn_id', 'execution_id', 'context_snapshot_id', 'source_message_id']) {
    const incomplete = { ...artifact }
    delete incomplete[missing]
    assert.equal(contracts.artifactSchema.safeParse(incomplete).success, false)
  }
  assert.equal(contracts.artifactSchema.safeParse({ ...artifact, object_ref: 'private' }).object_ref, undefined)
  assert.equal(contracts.retryDeliveryOperation.name, 'deliveries.retry')
  assert.equal(contracts.retryDeliveryOperation.kind, 'command')
  assert.equal(contracts.retryDeliveryOperation.idempotency, 'required')
  const retry = contracts.retryDeliveryOperation.input
  assert.deepEqual(retry.parse(fixtures.retryInput), fixtures.retryInput)
  for (const bad of [
    { ...fixtures.retryInput, failed_attempt_id: undefined }, { ...fixtures.retryInput, path: 'C:/source.txt' },
    { ...fixtures.retryInput, owner_id: 'U-1' },
  ]) assert.equal(retry.safeParse(bad).success, false)
  assert.equal(contracts.artifactProvenanceOperation.name, 'deliveries.provenance')
  assert.equal(contracts.artifactProvenanceOperation.kind, 'query')
  assert.equal(contracts.artifactProvenanceOperation.input.safeParse({ artifact_id: 'AR-17', path: '/host' }).success, false)
  assert.deepEqual(contracts.artifactProvenanceOperation.output.parse(fixtures.provenance), fixtures.provenance)
  assert.equal(contracts.artifactProvenanceOperation.output.safeParse({
    ...fixtures.provenance, source_event_type: '', input_ref_ids: ['a/b'],
  }).success, false)
})

test('identity.current and identity.switchRole keep strict role, capability and revision contracts', () => {
  const current = contracts.identityCurrentOperation
  assert.equal(current.name, 'identity.current')
  assert.equal(current.kind, 'query')
  assert.equal(current.idempotency, 'none')
  assert.deepEqual(current.input.parse({}), {})
  assert.equal(current.input.safeParse({ account_id: 'U-17' }).success, false)
  assert.deepEqual(current.output.parse(fixtures.identityCurrent), fixtures.identityCurrent)

  const switching = contracts.switchRoleOperation
  assert.equal(switching.name, 'identity.switchRole')
  assert.equal(switching.kind, 'command')
  assert.equal(switching.idempotency, 'required')
  const sample = fixtures.identitySwitchRole
  assert.deepEqual(contracts.switchRoleRequestSchema.parse(sample), sample)
  assert.deepEqual(switching.input.parse(sample.input), sample.input)
  assert.deepEqual(switching.output.parse(fixtures.identitySwitched), fixtures.identitySwitched)
  for (const bad of [
    { ...sample.input, expected_revision: 0 }, { ...sample.input, expected_revision: 1.5 },
    { ...sample.input, role: 'Owner' }, { ...sample.input, role: undefined },
    { ...sample.input, account_id: 'U-1' },
  ]) assert.equal(switching.input.safeParse(bad).success, false)
  for (const extra of [{ account_id: 'U-1' }, { schema_version: 2 }, { idempotency_key: '' }, { operation: 'identity.current' }]) {
    assert.equal(contracts.switchRoleRequestSchema.safeParse({ ...sample, ...extra }).success, false)
  }
  // The active role must be one of the held roles; capabilities only accept known names.
  assert.equal(contracts.identityCurrentSchema.safeParse({ ...fixtures.identityCurrent, active_role: 'Admin', roles: ['Member'] }).success, false)
  assert.equal(contracts.identityCurrentSchema.safeParse({ ...fixtures.identityCurrent, capabilities: ['root'] }).success, false)
  assert.equal(contracts.identityCurrentSchema.safeParse({ ...fixtures.identityCurrent, roles: [] }).success, false)
  assert.equal(contracts.identityCurrentSchema.safeParse({ ...fixtures.identityCurrent, revision: 0 }).success, false)
  assert.equal(contracts.identityCurrentSchema.safeParse({ ...fixtures.identityCurrent, token: 'secret' }).success, false)
  for (const code of ['ROLE_NOT_HELD', 'ROLE_FORBIDDEN', 'SELF_APPROVAL_FORBIDDEN']) {
    assert.ok(contracts.operationErrorCodes.includes(code), code)
  }
})

test('tool summaries stay read-only and policy decisions reject unknown fields or codes', () => {
  const { toolsList, toolPolicyDecision } = fixtures
  assert.deepEqual(contracts.toolsListOperation.input.parse({}), {})
  assert.equal(contracts.toolsListOperation.kind, 'query')
  assert.equal(contracts.toolsListOperation.idempotency, 'none')
  assert.deepEqual(contracts.toolsListOperation.output.parse(toolsList), toolsList)
  assert.deepEqual(toolsList.items.map(item => item.tool_id), ['fs.read', 'fs.write', 'shell.exec'])
  const shell = toolsList.items[2]
  assert.equal(shell.risk_level, 'high')
  for (const bad of [
    { ...shell, status: 'unknown' }, { ...shell, risk_level: 'critical' }, { ...shell, version: 0 },
    { ...shell, purpose: '   ' }, { ...shell, path: '/tmp/tool' }, { ...shell, credentials: [] },
    { ...shell, parameter_constraints: [{ name: 'Command', required: true, summary: 'x' }] },
    { ...shell, parameter_constraints: [{ name: 'command', required: true }] },
  ]) {
    assert.equal(contracts.toolSummarySchema.safeParse(bad).success, false)
  }
  assert.deepEqual(contracts.toolPolicyDecisionSchema.parse(toolPolicyDecision), toolPolicyDecision)
  for (const bad of [
    { ...toolPolicyDecision, decision: 'ask' }, { ...toolPolicyDecision, reason_code: 'unknown_reason' },
    { ...toolPolicyDecision, tool_id: '' }, { ...toolPolicyDecision, argument_summary: 'x'.repeat(1025) },
    { ...toolPolicyDecision, args: { path: 'a' } }, { ...toolPolicyDecision, host_path: '/tmp/a' },
  ]) {
    assert.equal(contracts.toolPolicyDecisionSchema.safeParse(bad).success, false)
  }
})

test('agent runtime catalog exposes read-only options and strict custom profile input', () => {
  const { agentRuntimeOptions, runtimeProfileDraft, saveRuntimeProfileResult } = fixtures
  assert.equal(contracts.catalogRuntimeOptionsOperation.name, 'agents.runtimeOptions')
  assert.equal(contracts.catalogRuntimeOptionsOperation.kind, 'query')
  assert.equal(contracts.catalogRuntimeOptionsOperation.idempotency, 'none')
  assert.deepEqual(contracts.catalogRuntimeOptionsOperation.input.parse({}), {})
  assert.equal(contracts.catalogRuntimeOptionsOperation.output.parse(agentRuntimeOptions).profiles.length, 1)
  assert.equal(contracts.catalogRuntimeOptionsOperation.output.parse(agentRuntimeOptions).model_policies.length, 1)

  assert.equal(contracts.saveRuntimeProfileOperation.name, 'agents.saveRuntimeProfile')
  assert.equal(contracts.saveRuntimeProfileOperation.kind, 'command')
  assert.equal(contracts.saveRuntimeProfileOperation.idempotency, 'required')
  assert.deepEqual(contracts.saveRuntimeProfileOperation.input.parse(runtimeProfileDraft), runtimeProfileDraft)
  assert.deepEqual(contracts.saveRuntimeProfileOperation.output.parse(saveRuntimeProfileResult), saveRuntimeProfileResult)

  for (const badInput of [
    { ...runtimeProfileDraft, runtime: 'claude' },
    { ...runtimeProfileDraft, approval_mode: 'ask' },
    { ...runtimeProfileDraft, allowed_tools: ['fs.read', 'fs.read'] },
    { ...runtimeProfileDraft, allowed_tools: Array.from({ length: 33 }, (_, index) => `tool.${index}`) },
    { ...runtimeProfileDraft, network: 'disabled' },
    { ...runtimeProfileDraft, execution_timeout_ms: 0 },
    { ...runtimeProfileDraft, execution_timeout_ms: 1.5 },
    { ...runtimeProfileDraft, execution_timeout_ms: 86_400_001 },
    { ...runtimeProfileDraft, supports_interrupt: true },
  ]) {
    assert.equal(contracts.runtimeProfileDraftSchema.safeParse(badInput).success, false, JSON.stringify(badInput))
  }
  assert.equal(contracts.saveRuntimeProfileResultSchema.safeParse({}).success, false)
  assert.equal(contracts.saveRuntimeProfileResultSchema.safeParse({ ...saveRuntimeProfileResult, extra: true }).success, false)

  const profile = agentRuntimeOptions.profiles[0]
  assert.deepEqual(contracts.catalogProfileOptionSchema.parse(profile), profile)
  assert.equal(contracts.catalogProfileOptionSchema.safeParse({
    ...profile, config: { ...profile.config, profile_version_id: 'other-profile' },
  }).success, false)
  assert.equal(contracts.catalogProfileOptionSchema.safeParse({ ...profile, status: 'draft' }).success, false)

  const policy = agentRuntimeOptions.model_policies[0]
  assert.deepEqual(contracts.catalogModelPolicyOptionSchema.parse(policy), policy)
  assert.equal(contracts.catalogModelPolicyOptionSchema.safeParse({
    ...policy, default_binding_id: null,
  }).success, true)
  assert.equal(contracts.catalogModelPolicyOptionSchema.safeParse({
    ...policy, candidates: [policy.candidates[0], policy.candidates[0]],
  }).success, false)
  assert.equal(contracts.catalogModelPolicyOptionSchema.safeParse({
    ...policy,
    candidates: [policy.candidates[0], {
      ...policy.candidates[0], id: 'ds42',
      selection: { ...policy.candidates[0].selection, model: 'deepseek-v4', route: 'deepseek/deepseek-v4' },
    }],
  }).success, true)
  assert.equal(contracts.catalogModelPolicyOptionSchema.safeParse({
    ...policy, default_binding_id: 'missing',
  }).success, false)
  assert.equal(contracts.catalogModelPolicyOptionSchema.safeParse({ ...policy, candidates: [] }).success, false)
  assert.equal(contracts.catalogRuntimeOptionsSchema.safeParse({ ...agentRuntimeOptions, extra: true }).success, false)
})

test('every operation error code has exactly one HTTP status mapping', () => {
  assert.deepEqual(Object.keys(contracts.operationHttpStatus).sort(), [...contracts.operationErrorCodes].sort())
  for (const code of contracts.operationErrorCodes) {
    const status = contracts.operationHttpStatus[code]
    assert.ok(Number.isInteger(status) && status >= 400 && status <= 599, code)
  }
  assert.equal(contracts.operationHttpStatus.MALFORMED_REQUEST, 400)
  assert.equal(contracts.operationHttpStatus.SESSION_EXPIRED, 401)
  assert.equal(contracts.operationHttpStatus.CAPABILITY_REQUIRED, 403)
  assert.equal(contracts.operationHttpStatus.EXECUTION_NOT_RETRYABLE, 409)
  assert.equal(contracts.operationHttpStatus.INTERNAL_ERROR, 500)
})
