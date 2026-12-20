import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as api from '@mofang/contracts/public'
import * as internal from '@mofang/contracts/internal'
import mvp from '../fixtures/contracts/mvp-v0.1.json' with { type: 'json' }
import v1 from '../fixtures/contracts/v1.json' with { type: 'json' }

test('workspace writes and cancellation require an attempt, intent key, and revision where applicable', () => {
  const { rename } = mvp
  const cases = [
    [api.createWorkspaceOperation, api.createWorkspaceRequestSchema, { name: '研究' }],
    [api.renameWorkspaceOperation, api.renameWorkspaceRequestSchema, rename.input],
    [api.cancelTaskOperation, api.cancelTaskRequestSchema, { task_id: 'T-17', execution_id: 'E-17', expected_revision: 2 }],
  ]
  for (const [operation, schema, input] of cases) {
    const command = { ...rename, input, operation: operation.name }
    assert.equal(operation.idempotency, 'required')
    assert.deepEqual(schema.parse(command), command)
    for (const [field, value] of [['idempotency_key', undefined], ['request_id', ' '], ['schema_version', 2]]) {
      assert.equal(schema.safeParse({ ...command, [field]: value }).success, false)
    }
    assert.equal(schema.safeParse({ ...command, input: { ...input, owner_id: 'other' } }).success, false)
  }
  assert.equal(api.renameWorkspaceOperation.input.safeParse({ ...rename.input, expected_revision: 0 }).success, false)
  assert.equal(api.cancelTaskOperation.input.safeParse({ task_id: 'T-17', execution_id: 'E-17' }).success, false)
  assert.equal(api.cancelTaskOperation.input.safeParse({ task_id: 'T-17', execution_id: 'E-17', expected_revision: 1, owner_id: 'U-1' }).success, false)
  assert.equal(api.workspaceNameSchema.parse('  研究  '), '研究')
  assert.equal(api.workspaceNameSchema.safeParse(' '.repeat(65)).success, false)
  assert.equal(api.workspaceNameSchema.safeParse('a'.repeat(65)).success, false)
  assert.deepEqual(api.createWorkspaceOperation.input.parse({ name: mvp.workspaceName.input }), { name: mvp.workspaceName.normalized })
  for (const name of mvp.workspaceName.controlCharacters) {
    assert.equal(api.createWorkspaceOperation.input.safeParse({ name }).success, false)
    assert.equal(api.renameWorkspaceOperation.input.safeParse({ ...rename.input, name }).success, false)
  }
  assert.equal(api.listTasksOperation.input.safeParse({ workspace_id: 'W-3', limit: 101 }).success, false)
  assert.deepEqual(api.recentTasksOperation.input.parse({ limit: 10 }), { limit: 10 })
  assert.equal(api.recentTasksOperation.input.safeParse({ limit: 101 }).success, false)
  assert.equal(api.recentTasksOperation.input.safeParse({ workspace_id: 'W-3' }).success, false)
  assert.equal(api.getTaskOperation.output, api.inspectTaskOperation.output)
  assert.equal(api.inspectTaskOperation.input.safeParse({ task_id: 'T-17', command: 'start', pid: 411 }).success, false)
})

test('binding is additive in v1 and guarded by negotiated capabilities and a strict MVP payload', () => {
  assert.deepEqual(api.submitTaskRequestSchema.parse(v1.submit), v1.submit)
  for (const capabilities of [undefined, { model_binding_selection: true }, { ...mvp.capabilities, schema_version: 2 }]) {
    assert.equal(api.supportsModelBinding(capabilities), false)
  }
  assert.equal(api.supportsModelBinding(mvp.capabilities), true)
  assert.equal(api.supportsModelBinding({ ...mvp.capabilities, model_binding_selection: false }), false)
  const input = { ...v1.submit.input, input_refs: [], model_binding_id: 'binding-2' }
  assert.deepEqual(api.mvpSubmitTaskSchema.parse(input), input)
  assert.deepEqual(api.submitTaskRequestSchema.parse({ ...v1.submit, input }).input, input)
  for (const foreign of [
    { model_binding_id: 'https://invalid/secret' }, { model_binding_id: 'auto/agnes-2.5-flash' },
    { model_binding_id: ['binding-2'] }, { api_key: 'opaque' }, { base_url: 'http://127.0.0.1' },
    { env: {} }, { cwd: '/tmp/foreign' }, { runtime: 'other' }, { args: ['--tools'] },
  ]) assert.equal(api.submitTaskOperation.input.safeParse({ ...input, ...foreign }).success, false)
  assert.deepEqual(api.mvpSubmitTaskSchema.parse({ ...input, input_refs: ['input-1'] }).input_refs, ['input-1'])
  for (const bad of [{ input_refs: ['/host/file'] }, { input_refs: ['C:/report.csv'] }, { input_refs: ['a\\b'] },
    { input_refs: Array.from({ length: 33 }, (_, index) => 'input-' + index) }]) {
    assert.equal(api.mvpSubmitTaskSchema.safeParse({ ...input, ...bad }).success, false)
  }
  assert.equal(api.mvpSubmitTaskSchema.safeParse({ ...input, input_refs: ['a b'] }).success, false)
  assert.equal(api.mvpSubmitTaskSchema.safeParse({ ...input, goal: 'x'.repeat(8001) }).success, false)
  assert.equal(api.platformStatusSchema.safeParse({
    database: 'ready', initialized: false, worker: 'ready', ...mvp.capabilities,
  }).success, false)
})

test('run summaries can represent multiple providers with no automatic default and bounded access states', () => {
  const candidate = mvp.modelSelection
  const alternate = {
    model_binding_id: 'binding-3',
    selection: { ...candidate.selection, provider: 'agnes', route: 'agnes/agnes-3.0-flash' },
    access: { state: 'unavailable', reason: 'authentication_failed', scope: 'account', cooldown_until: null },
  }
  const summary = {
    agent_id: 'pi', agent_version_id: 'pi-v1', label: 'Pi', runtime: 'pi',
    model_candidates: [candidate, alternate], default_model_binding_id: null,
    capabilities: {
      supports_interrupt: true, approval_mode: 'none', allowed_tools: [],
      network: 'gateway_only', execution_timeout_ms: 120000,
    },
    required_deliveries: [{ key: 'result', name: 'result.md' }],
  }
  assert.deepEqual(api.agentRunSummarySchema.parse(summary), summary)
  assert.equal(api.agentRunSummarySchema.safeParse({ ...summary, default_model_binding_id: 'foreign' }).success, false)
  assert.equal(api.agentRunSummarySchema.safeParse({ ...summary, model_candidates: [candidate, candidate] }).success, false)
  assert.equal(api.modelAccessSchema.safeParse({ ...candidate.access, cooldown_until: null }).success, false)
  assert.equal(api.modelRouteSummarySchema.safeParse({ ...candidate.selection, route: 'agnes/agnes-3.0-flash' }).success, false)
  const selection = { model_binding_id: candidate.model_binding_id, requested_route: candidate.selection, actual_route: null }
  const history = { ...v1.queued, selected_model: selection }
  assert.deepEqual(api.taskViewSchema.parse(history), history)
  const policy = {
    schema_version: 1, default_binding_id: null,
    candidates: [candidate, alternate].map(({ model_binding_id: id, selection: { provider, model, route } }) =>
      ({ id, provider, model, route })),
  }
  assert.deepEqual(internal.modelSelectionPolicySchema.parse(policy), policy)
  assert.equal(internal.modelSelectionPolicySchema.safeParse({ ...policy, schema_version: 2 }).success, false)
})

test('model candidates may declare provider effort options and a valid default', () => {
  const candidate = {
    ...mvp.modelSelection,
    effort_options: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'max', label: 'Max' }],
    default_effort_id: 'high',
  }
  assert.deepEqual(api.modelCandidateSchema.parse(candidate), candidate)
  assert.equal(api.modelCandidateSchema.safeParse({ ...candidate, default_effort_id: 'ultra' }).success, false)
  assert.equal(api.modelCandidateSchema.safeParse({ ...candidate, effort_options: [] }).success, false)
  const legacy = { ...candidate }
  delete legacy.effort_options
  delete legacy.default_effort_id
  assert.deepEqual(api.modelCandidateSchema.parse(legacy), legacy)
})

test('request lookup exposes only resources for allowed idempotent commands', () => {
  const { input, output } = mvp.lookup
  assert.deepEqual(api.lookupRequestOperation.input.parse(input), input)
  assert.deepEqual(api.lookupRequestOperation.output.parse(output), output)
  assert.deepEqual(api.lookupRequestOperation.output.parse({ status: 'not_found' }), { status: 'not_found' })
  const continuationLookup = { operation: 'tasks.continue', idempotency_key: 'continue-17' }
  assert.deepEqual(api.lookupRequestOperation.input.parse(continuationLookup), continuationLookup)
  const continuationResource = { operation: 'tasks.continue', task_id: 'T-17', turn_id: 'U-2', execution_id: 'E-2' }
  const continuationOutput = { status: 'found', resource: continuationResource }
  assert.deepEqual(api.lookupRequestOperation.output.parse(continuationOutput), continuationOutput)
  const retryLookup = { operation: 'tasks.retry', idempotency_key: 'retry-17-1' }
  assert.deepEqual(api.lookupRequestOperation.input.parse(retryLookup), retryLookup)
  const retryResource = { operation: 'tasks.retry', task_id: 'T-17', turn_id: 'U-2', execution_id: 'E-19' }
  assert.deepEqual(api.lookupRequestOperation.output.parse({ status: 'found', resource: retryResource }),
    { status: 'found', resource: retryResource })
  for (const field of ['turn_id', 'execution_id']) {
    const resource = { ...continuationResource }
    delete resource[field]
    assert.equal(api.lookupRequestOperation.output.safeParse({ status: 'found', resource }).success, false)
  }
  for (const modified of [{ operation: 'tasks.inspect' }, { operation: 'artifacts.issueTicket' }, { actor_id: 'other' }]) {
    assert.equal(api.lookupRequestOperation.input.safeParse({ ...input, ...modified }).success, false)
  }
  assert.equal(api.lookupRequestOperation.output.safeParse({
    status: 'found', resource: { operation: 'workspaces.create', task_id: 'T-17' },
  }).success, false)
  assert.equal(api.lookupRequestOperation.output.safeParse({
    status: 'found', resource: { operation: 'tasks.continue', workspace_id: 'W-3' },
  }).success, false)
  const deliveryLookup = { operation: 'deliveries.retry', idempotency_key: 'delivery-retry-1' }
  assert.deepEqual(api.lookupRequestOperation.input.parse(deliveryLookup), deliveryLookup)
  const deliveryResource = {
    operation: 'deliveries.retry', task_id: 'T-17', execution_id: 'E-19',
    item_id: 'I-1', attempt_id: 'A-2', status: 'verified',
  }
  assert.deepEqual(api.lookupRequestOperation.output.parse({ status: 'found', resource: deliveryResource }),
    { status: 'found', resource: deliveryResource })
  for (const field of ['task_id', 'execution_id', 'item_id', 'attempt_id', 'status']) {
    const resource = { ...deliveryResource }
    delete resource[field]
    assert.equal(api.lookupRequestOperation.output.safeParse({ status: 'found', resource }).success, false)
  }
})

test('shared error messages and result classification come from the public contract', () => {
  assert.equal(api.operationErrorMessage('INPUT_NAME_CONFLICT'), '附件存在重名，请改名后重试。')
  assert.equal(api.operationErrorMessage('NOT_A_CODE'), undefined)
  assert.deepEqual(api.failedTaskResults, ['timed_out', 'execution_failed', 'delivery_failed'])
  assert.deepEqual(api.unfinishedTaskResults, ['pending', 'awaiting_input'])
  assert.equal(api.isFailedTaskResult('execution_failed'), true)
  assert.equal(api.isFailedTaskResult('delivered'), false)
  assert.equal(api.isPreStartExecutionState('Queued'), true)
  assert.equal(api.isPreStartExecutionState('Starting'), false)
  assert.equal(api.isProblemExecutionState('NeedsAttention'), true)
  assert.equal(api.isProblemExecutionState('Running'), false)
})

test('continuation MVP input trims the message and rejects unvalidated references', () => {
  const input = {
    task_id: 'T-17', session_id: 'S-17', expected_turn_id: 'U-1', message: '  补充要求  ', input_refs: [],
  }
  assert.deepEqual(api.mvpContinueTaskSchema.parse(input), { ...input, message: '补充要求' })
  assert.deepEqual(api.mvpContinueTaskSchema.parse({ ...input, artifact_refs: [] }), {
    ...input, message: '补充要求', artifact_refs: [],
  })
  assert.deepEqual(api.mvpContinueTaskSchema.parse({ ...input, input_refs: ['input-1'] }).input_refs, ['input-1'])
  for (const bad of [
    { message: '   ' }, { message: 'x'.repeat(8001) }, { input_refs: ['/host/file'] }, { input_refs: ['C:/report.csv'] },
    { input_refs: ['a:b'] }, { artifact_refs: ['artifact-1'] },
    { workspace_id: 'W-3' }, { owner_id: 'other' }, { actor_id: 'other' }, { expected_turn_id: undefined },
  ]) {
    assert.equal(api.mvpContinueTaskSchema.safeParse({ ...input, ...bad }).success, false)
  }
  assert.equal(api.continueTaskOperation.idempotency, 'required')
  assert.equal(api.continueTaskOperation.input, api.continueTaskSchema)
})

test('session replay shares Timeline frames and requests a snapshot on future or malformed input', () => {
  const newEvents = [
    ['task.accepted', { execution_state: 'Queued' }],
    ['execution.state_changed', { execution_state: 'Interrupting', task_result: 'pending' }],
    ['runtime.failed', { code: 'FUTURE_ERROR', diagnostic_id: 'diag', failure_phase: 'execution' }],
    ['delivery.updated', { item: { key: 'result', required: true, status: 'verified' }, artifact_ids: ['file-1'] }],
  ]
  const frames = newEvents.map(([event_type, payload]) => ({ ...v1.finished, event: { ...v1.finished.event, event_type, payload } }))
  assert.deepEqual(api.sessionEventsOperation.output.parse({
    frames, next_cursor: null, high_watermark: v1.queued.event_cursor,
  }).frames, frames)
  assert.equal(api.readSessionFrame(v1.finished).kind, 'frame')
  assert.deepEqual(api.readSessionFrame({ ...v1.finished, event: { ...v1.finished.event, event_version: 2 } }), {
    kind: 'refresh_snapshot', reason: 'unsupported_event_version',
  })
  assert.equal(api.readSessionFrame({ ...v1.finished, event: { ...v1.finished.event, event_type: 'future.kind' } }).kind,
    'refresh_snapshot')
  assert.equal(api.sessionWatchSchema.safeParse({ session_id: 'S-17', owner_id: 'other' }).success, false)
  assert.equal(api.sessionSubscriptionSchema.safeParse({ subscription_id: 'stream-1' }).success, true)
  assert.equal(api.sessionUnwatchResultSchema.safeParse({ closed: true }).success, true)
  assert.equal(api.watchSessionSubscription.frame, api.sessionFrameSchema)
  assert.equal(api.unwatchSessionSubscription.input, api.watchSessionSubscription.receipt)
  assert.equal(api.apiErrorSchema.safeParse({ ...v1.versionConflict, code: 'FUTURE_CODE' }).success, true)
})

test('public file access accepts only opaque references and omits ticket, paths, and Worker evidence', () => {
  const privateFields = { ticket: 'secret', path: '/tmp/file', rpc: { raw: true }, generation: 'test' }
  for (const field of ['issueArtifactTicketOperation', 'modelSelectionPolicySchema', 'workerCommandSchema', 'workerReportSchema']) {
    assert.equal(Object.hasOwn(api, field), false)
  }
  assert.equal(api.artifactReferenceSchema.safeParse({ artifact_id: '/host/file.md' }).success, false)
  assert.equal(api.artifactReferenceSchema.safeParse({ artifact_id: 'file-1', ...privateFields }).success, false)
  const previewLimits = { max_bytes: 262144, max_lines: 2000 }
  const preview = { name: 'result.md', size_bytes: 3, kind: 'markdown', text: 'abc', limits: previewLimits }
  assert.deepEqual(api.artifactPreviewSchema.parse({ ...preview, ...privateFields }), preview)
  for (const kind of ['markdown', 'text', 'json', 'csv', 'tsv']) {
    assert.equal(api.artifactPreviewSchema.safeParse({ ...preview, kind }).success, true)
  }
  for (const bad of [
    { kind: 'html' }, { limits: { max_bytes: 0, max_lines: 2000 } }, { limits: { max_bytes: 262144 } }, { kind: undefined },
  ]) assert.equal(api.artifactPreviewSchema.safeParse({ ...preview, ...bad }).success, false)
  assert.equal(api.artifactPreviewKindFor('notes.csv', 'text/csv'), 'csv')
  assert.equal(api.artifactPreviewKindFor('notes.TSV', 'text/tab-separated-values'), 'tsv')
  assert.equal(api.artifactPreviewKindFor('result.json', 'application/json'), 'json')
  assert.equal(api.artifactPreviewKindFor('result.json', 'text/plain'), undefined)
  assert.equal(api.artifactPreviewKindFor('report.pdf', 'application/pdf'), undefined)
  assert.deepEqual(api.artifactPreviewLimits, { maxBytes: 262144, maxLines: 2000 })
  assert.deepEqual(api.artifactSaveResultSchema.parse({ status: 'cancelled', ...privateFields }), { status: 'cancelled' })
  assert.equal(internal.issueArtifactTicketOperation.input, api.artifactReferenceSchema)
  const request = { artifact_id: 'file-1', window_id: mvp.start.generation, action: 'preview' }
  assert.equal(internal.desktopIssueArtifactTicket.input.safeParse(request).success, true)
  assert.equal(internal.desktopIssueArtifactTicket.input.safeParse({ ...request, action: 'copy' }).success, true)
  assert.equal(internal.desktopIssueArtifactTicket.input.safeParse({ ...request, action: 'delete' }).success, false)
  assert.equal(internal.desktopIssueArtifactTicket.input.safeParse({ ...request, path: '/host/file.md' }).success, false)
  assert.equal(internal.desktopConsumeArtifactTicket.input.safeParse({ ...request, ticket: mvp.start.command_id }).success, true)
  assert.equal(internal.desktopConsumeArtifactTicket.input.safeParse({ ...request, ticket: 'file-1' }).success, false)
  assert.equal(internal.desktopConsumeArtifactTicket.output.parse({ ...preview, ...privateFields }).kind, 'markdown')
  assert.equal(internal.desktopConsumeArtifactTicket.output.parse({ name: 'result.md', size_bytes: 3, text: 'abc' }).text, 'abc')
  assert.equal(api.artifactReferenceSchema.safeParse(request).success, false)
})

test('Worker commands and responses reject wrong protocol, generation, command, execution and revision', () => {
  const { start } = mvp
  const idle = { version: start.version, generation: start.generation, command_id: start.command_id }
  const correlation = { ...idle, execution_id: start.execution_id, revision: start.revision, command: start.command }
  const response = { ...correlation, kind: 'worker.response', ok: true, disposition: 'accepted' }
  const accepted = internal.parseWorkerCommand(start, start.generation)
  assert.deepEqual(accepted, start)
  assert.deepEqual(internal.parseWorkerResponse(response, accepted), response)
  const other = '2b6538c8-f612-4533-8673-2da11d24256e'
  for (const modified of [
    { version: 2 }, { generation: other }, { command_id: other }, { command: 'interrupt' },
    { execution_id: undefined }, { execution_id: 'E-18' }, { revision: 3 }, { confirmed_stopped: true },
  ]) assert.equal(internal.parseWorkerResponse({ ...response, ...modified }, accepted), null)
  assert.equal(internal.parseWorkerCommand({ ...start, generation: other }, start.generation), null)
  for (const injected of [
    { cwd: '/root' }, { apiKey: 'secret' }, { baseUrl: 'http://localhost' }, { tools: [] },
    { route: 'auto/agnes-2.5-flash' }, { route: 'group/agnes-2.5-flash' },
  ]) {
    assert.equal(internal.workerCommandSchema.safeParse({ ...start, plan: { ...start.plan, ...injected } }).success, false)
  }
  for (const command of ['probe', 'close']) {
    assert.equal(internal.workerCommandSchema.safeParse({ ...idle, kind: start.kind, command }).success, true)
  }
  assert.equal(internal.workerResponseSchema.safeParse({
    ...idle, kind: 'worker.response', command: 'probe', ok: true, runtime: { status: 'ready', version: '1.10.0' },
  }).success, true)
  assert.equal(internal.workerResponseSchema.safeParse({
    ...idle, kind: 'worker.response', command: 'close', ok: false, code: 'invalid_state',
  }).success, true)
  const inspect = { ...correlation, kind: 'worker.command', command: 'inspect', previous_generation: other }
  assert.deepEqual(internal.parseWorkerCommand(inspect, start.generation), inspect)
})

test('Worker reports preserve source deduplication and require positive evidence for end or stop', () => {
  const { start, report } = mvp
  assert.deepEqual(internal.parseWorkerReport(report, start), report)
  for (const modified of [{ execution_id: undefined }, { source_key: undefined }, { revision: 3 }, { raw_rpc: {} }]) {
    assert.equal(internal.parseWorkerReport({ ...report, ...modified }, start), null)
  }
  for (const evidence of [
    { outcome: 'normal', evidence: 'settled_with_final_answer', candidate_text: '', actual_route: null },
    { outcome: 'failed', evidence: 'owned_process_exited', exit_code: null, signal: null },
    { outcome: 'interrupted', evidence: 'settled_aborted' },
    { outcome: 'normal', evidence: 'unconfirmed', reason: 'timeout' },
  ]) assert.equal(internal.runtimeEvidenceSchema.safeParse(evidence).success, false)
  for (const evidence of [
    { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null },
    { outcome: 'failed', evidence: 'settled_with_failure', code: 'rate_limited', http_status: 429 },
    { outcome: 'unknown', evidence: 'unconfirmed', reason: 'missing_settled' },
    { outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: start.command_id },
  ]) assert.deepEqual(internal.runtimeEvidenceSchema.parse(evidence), evidence)
  const evidence = { outcome: 'unknown', evidence: 'unconfirmed', reason: 'missing_settled' }
  assert.equal(internal.workerRunStateSchema.safeParse({ state: 'finished', evidence }).success, false)
  const unknown = { state: 'unknown', last_trusted_at: null, evidence }
  assert.deepEqual(internal.workerRunStateSchema.parse(unknown), unknown)
})

test('task context v2 requires versioned history, inputs, artifacts and authorization while v1 stays readable', () => {
  const v1 = {
    actor_id: 'U-1', instance_id: 'I-1', workspace_id: 'W-3', auth_version: 1, security_epoch: 1, input_refs: [],
  }
  assert.deepEqual(internal.taskContextSpecSchema.parse(v1), v1)
  assert.deepEqual(internal.taskContextSpecV1Schema.parse(v1), v1)

  const authorization = {
    basis: 'local_session', actor_id: 'U-1', workspace_id: 'W-3', auth_version: 1, security_epoch: 1,
    checked_at: '2026-12-15T00:00:00Z',
  }
  const message = { message_id: 'M-1', turn_id: 'U-1', role: 'user', sequence: 1 }
  const input = {
    input_id: 'input-1', version: 1, name: 'report.csv', media_type: 'text/csv', size_bytes: 120,
    sha256: 'a'.repeat(64), expires_at: '2026-12-20T00:00:00Z',
  }
  const artifact = {
    artifact_id: 'AR-17', turn_id: 'U-1', execution_id: 'E-17', name: 'result.md', sha256: 'b'.repeat(64),
    availability: 'available',
  }
  const v2 = {
    schema_version: 2, actor_id: 'U-1', instance_id: 'I-1', workspace_id: 'W-3',
    auth_version: 1, security_epoch: 1, history_messages: [message], input_refs: [input],
    artifact_refs: [artifact], authorization,
  }
  assert.deepEqual(internal.taskContextSpecSchema.parse(v2), v2)
  assert.deepEqual(internal.taskContextSpecV2Schema.parse(v2), v2)
  const empty = { ...v2, history_messages: [], input_refs: [], artifact_refs: [] }
  assert.deepEqual(internal.taskContextSpecSchema.parse(empty), empty)
  assert.deepEqual(internal.taskContextSpecSchema.parse({
    ...v2, input_refs: [{ ...input, sha256: 'A'.repeat(64) }],
  }).input_refs[0].sha256, 'A'.repeat(64))

  const invalid = [
    { ...v2, schema_version: 1 }, { ...v2, schema_version: 3 }, { ...v2, schema_version: undefined },
    { ...v2, actor_id: undefined }, { ...v2, instance_id: undefined }, { ...v2, workspace_id: undefined },
    { ...v2, auth_version: 0 }, { ...v2, security_epoch: 0 }, { ...v2, history_messages: undefined },
    { ...v2, input_refs: undefined }, { ...v2, artifact_refs: undefined }, { ...v2, authorization: undefined },
    { ...v2, unknown: true }, { ...v2, authorization: { ...authorization, basis: 'client_claimed' } },
    { ...v2, authorization: { ...authorization, actor_id: undefined } },
    { ...v2, authorization: { ...authorization, unknown: true } },
    { ...v2, history_messages: [{ ...message, role: 'system' }] },
    { ...v2, history_messages: [{ ...message, sequence: 0 }] },
    { ...v2, history_messages: [{ ...message, turn_id: undefined }] },
    { ...v2, history_messages: [{ ...message, unknown: true }] },
    { ...v2, input_refs: [{ ...input, version: 0 }] },
    { ...v2, input_refs: [{ ...input, name: ' ' }] },
    { ...v2, input_refs: [{ ...input, media_type: '' }] },
    { ...v2, input_refs: [{ ...input, size_bytes: -1 }] },
    { ...v2, input_refs: [{ ...input, sha256: 'xyz' }] },
    { ...v2, input_refs: [{ ...input, expires_at: 'tomorrow' }] },
    { ...v2, input_refs: [{ ...input, unknown: true }] },
    { ...v2, artifact_refs: [{ ...artifact, availability: 'unknown' }] },
    { ...v2, artifact_refs: [{ ...artifact, execution_id: undefined }] },
    { ...v2, artifact_refs: [{ ...artifact, unknown: true }] },
    { ...v2, history_messages: Array.from({ length: 257 }, (_, index) => ({ ...message, message_id: 'M-' + index })) },
    { ...v2, input_refs: Array.from({ length: 33 }, (_, index) => ({ ...input, input_id: 'input-' + index })) },
    { ...v2, artifact_refs: Array.from({ length: 65 }, (_, index) => ({ ...artifact, artifact_id: 'AR-' + index })) },
    { ...v1, input_refs: ['input-1'] }, { ...v1, schema_version: 2 }, { ...v1, unknown: true },
  ]
  for (const candidate of invalid) {
    assert.equal(internal.taskContextSpecSchema.safeParse(candidate).success, false)
  }
  assert.equal(internal.taskContextSpecV2Schema.safeParse(v1).success, false)
  assert.equal(internal.taskContextSpecV1Schema.safeParse(v2).success, false)
  assert.equal(internal.taskContextSpecSchema.safeParse({ ...v2, input_refs: [{ ...input, size_bytes: 1_000_000_001 }] }).success, false)
  assert.equal(internal.taskContextSpecSchema.safeParse({ ...v2, history_messages: [{ ...message, sequence: 1_000_001 }] }).success, false)
})

test('messages and per-turn timeline are strict read projections with optional replay floor metadata', () => {
  const { sessionMessages, taskTimeline } = v1
  assert.equal(api.sessionMessagesOperation.name, 'sessions.messages')
  assert.equal(api.sessionMessagesOperation.kind, 'query')
  assert.equal(api.taskTimelineOperation.name, 'tasks.timeline')
  assert.equal(api.taskTimelineOperation.kind, 'query')
  assert.deepEqual(api.sessionMessagesOperation.output.parse(sessionMessages), sessionMessages)
  assert.deepEqual(api.taskTimelineOperation.output.parse(taskTimeline), taskTimeline)
  assert.deepEqual(api.sessionMessagesOperation.input.parse({ session_id: 'S-17', turn_id: 'U-2', cursor: 'M-1', limit: 10 }),
    { session_id: 'S-17', turn_id: 'U-2', cursor: 'M-1', limit: 10 })
  assert.deepEqual(api.taskTimelineOperation.input.parse({ task_id: 'T-17', turn_id: 'U-2' }), { task_id: 'T-17', turn_id: 'U-2' })
  for (const bad of [
    { session_id: 'S-17', owner_id: 'U-1' }, { session_id: 'S-17', actor_id: 'U-1' },
    { session_id: 'S-17', limit: 101 }, { session_id: 'S-17', limit: 0 },
  ]) assert.equal(api.sessionMessagesOperation.input.safeParse(bad).success, false)
  for (const bad of [{ task_id: 'T-17', workspace_id: 'W-3' }, { task_id: 'T-17', owner_id: 'U-1' }]) {
    assert.equal(api.taskTimelineOperation.input.safeParse(bad).success, false)
  }
  const message = sessionMessages.items[0]
  assert.equal(api.sessionMessageSchema.safeParse({ ...message, role: 'system' }).success, false)
  assert.equal(api.sessionMessageSchema.safeParse({ ...message, path: 'C:/secret.txt' }).success, false)
  assert.equal(api.sessionMessageSchema.safeParse({ ...message, kind: 'outcome_notice' }).success, true)
  assert.equal(api.sessionMessageSchema.safeParse({ ...message, kind: 'system' }).success, false)
  const turn = taskTimeline.turns[0]
  const timelineMessage = turn.messages[0]
  assert.equal(api.timelineMessageSchema.safeParse({ ...timelineMessage, kind: 'outcome_notice' }).success, true)
  assert.equal(api.timelineMessageSchema.safeParse({ ...timelineMessage, kind: 'note' }).success, false)
  assert.equal(api.turnTimelineSchema.safeParse({ ...turn, status: 'unknown' }).success, false)
  assert.equal(api.turnTimelineSchema.safeParse({ ...turn, clarification: { awaiting_input: true } }).success, false)
  assert.deepEqual(api.turnTimelineSchema.parse({
    ...turn, clarification: { awaiting_input: true, message_id: 'M-2', text: '请补充时间范围。' },
  }).clarification, { awaiting_input: true, message_id: 'M-2', text: '请补充时间范围。' })
  assert.equal(api.turnTimelineSchema.safeParse({
    ...turn, files: [{ event_id: 'EV-19', item: { key: 'result' }, artifact_ids: [], occurred_at: turn.created_at }],
  }).success, false)
  const sessionOutput = {
    frames: [{ kind: 'gap', from_sequence: 1, to_sequence: 2, reason: 'retained', snapshot: v1.unconfirmed }],
    next_cursor: null, high_watermark: v1.unconfirmed.event_cursor, replay_floor: 3,
  }
  assert.deepEqual(api.sessionEventsOperation.output.parse(sessionOutput), sessionOutput)
  assert.equal(api.sessionEventsOperation.output.parse({
    frames: [], next_cursor: null, high_watermark: v1.unconfirmed.event_cursor,
  }).replay_floor, undefined)
})

test('reviews.create binds evidence and conclusion without allowing direct success', () => {
  const { reviewInput, reviewRecord } = v1
  assert.equal(api.createReviewOperation.name, 'reviews.create')
  assert.equal(api.createReviewOperation.kind, 'command')
  assert.equal(api.createReviewOperation.idempotency, 'required')
  assert.deepEqual(api.createReviewOperation.input.parse(reviewInput), reviewInput)
  assert.deepEqual(api.createReviewOperation.output.parse(reviewRecord), reviewRecord)
  for (const conclusion of ['unresolved', 'running', 'not_sent', 'stopped', 'timed_out', 'failed', 'normal']) {
    assert.equal(api.reviewConclusionSchema.safeParse(conclusion).success, true)
  }
  for (const conclusion of ['succeeded', 'delivered', 'pending', 'unknown', '']) {
    assert.equal(api.reviewConclusionSchema.safeParse(conclusion).success, false)
    assert.equal(api.createReviewOperation.input.safeParse({ ...reviewInput, conclusion }).success, false)
  }
  for (const bad of [
    { ...reviewInput, evidence_refs: [] }, { ...reviewInput, evidence_refs: ['EV-1', { path: '/tmp/x' }] },
    { ...reviewInput, reason: '   ' }, { ...reviewInput, expected_revision: 0 },
    { ...reviewInput, reviewer_id: 'U-1' }, { ...reviewInput, created_at: 'now' },
    { ...reviewInput, candidate_text: '   ' }, { ...reviewInput, candidate_text: 'x'.repeat(1024 * 1024 + 1) },
  ]) assert.equal(api.createReviewOperation.input.safeParse(bad).success, false)
  assert.deepEqual(api.createReviewOperation.input.parse({ ...reviewInput, conclusion: 'normal', candidate_text: '可信回答' }),
    { ...reviewInput, conclusion: 'normal', candidate_text: '可信回答' })
  for (const bad of [
    { ...reviewRecord, conclusion: 'delivered' }, { ...reviewRecord, evidence_refs: [] },
    { ...reviewRecord, reviewer_id: '' }, { ...reviewRecord, revision: 0 },
  ]) assert.equal(api.createReviewOperation.output.safeParse(bad).success, false)
})

test('approval level is an optional, validated input on task submission and continuation', () => {
  const submit = v1.submit.input
  const continuation = v1.continue.input
  // The Desktop MVP contract does not accept artifact references from continuation input.
  const mvpContinuation = { ...continuation, artifact_refs: [] }
  for (const level of ['read_only', 'auto', 'full_access']) {
    assert.equal(api.submitTaskSchema.safeParse({ ...submit, approval_level: level }).success, true)
    assert.equal(api.mvpSubmitTaskSchema.safeParse({ ...submit, approval_level: level }).success, true)
    assert.equal(api.continueTaskSchema.safeParse({ ...continuation, approval_level: level }).success, true)
    assert.equal(api.mvpContinueTaskSchema.safeParse({ ...mvpContinuation, approval_level: level }).success, true)
  }
  // Older callers omit the field and the host records auto by default.
  const omitted = { ...submit }
  delete omitted.approval_level
  assert.equal(api.submitTaskSchema.safeParse(omitted).success, true)
  const omittedContinue = { ...continuation }
  delete omittedContinue.approval_level
  assert.equal(api.continueTaskSchema.safeParse(omittedContinue).success, true)
  for (const bad of ['unrestricted', 'readonly', '', 1, null]) {
    assert.equal(api.submitTaskSchema.safeParse({ ...submit, approval_level: bad }).success, false)
    assert.equal(api.continueTaskSchema.safeParse({ ...continuation, approval_level: bad }).success, false)
  }
  assert.equal(api.defaultApprovalLevel, 'auto')

  const legacyPolicy = { schema_version: 1, policy_rules_version: 1, allowed_tools: [], approval_mode: 'none', tools: [] }
  assert.equal(internal.toolPolicySnapshotSchema.safeParse(legacyPolicy).success, true)
  assert.equal(internal.toolPolicySnapshotSchema.safeParse({ ...legacyPolicy, approval_level: 'read_only' }).success, true)
  assert.equal(internal.toolPolicySnapshotSchema.safeParse({ ...legacyPolicy, approval_level: 'manual' }).success, false)
})
