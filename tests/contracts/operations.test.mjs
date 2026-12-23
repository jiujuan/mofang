import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as contracts from '@mofang/contracts/public'
import {
  continueTaskHttp, continueTaskOperation, continueTaskRequestSchema, continueTaskResponseSchema,
  inputRefSchema, retryTaskHttp, retryTaskOperation, retryTaskReceiptSchema, retryTaskRequestSchema,
  retryTaskResponseSchema, submitTaskHttp, submitTaskOperation, submitTaskRequestSchema, uploadInputsOperation,
  taskContextHttp, taskContextOperation, taskContextResultSchema,
} from '@mofang/contracts/public'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

test('tasks.submit keeps the v1 command, receipt and HTTP mapping aligned', () => {
  const { submit, receipt, versionConflict, submitHttp } = fixtures
  const operation = submitTaskOperation
  assert.equal(operation.name, submit.operation)
  assert.equal(operation.kind, 'command')
  assert.equal(operation.idempotency, 'required')
  assert.deepEqual(operation.input.parse(submit.input), submit.input)
  assert.deepEqual(operation.output.parse(receipt), receipt)
  assert.deepEqual(operation.error.parse(versionConflict), versionConflict)
  assert.equal(submitTaskHttp.operation, operation)
  assert.equal(submitTaskHttp.method, submitHttp.method)
  assert.equal(submitTaskHttp.path, submitHttp.path)
  assert.equal(submitTaskHttp.successStatus, submitHttp.successStatus)
})

test('tasks.continue maps the continue command, headers and 202 acceptance to the turn endpoint', () => {
  const { continue: sample, continueHttp, continueReceipt, receipt, accessDenied } = fixtures
  const operation = continueTaskOperation
  assert.equal(operation.name, sample.operation)
  assert.equal(operation.kind, 'command')
  assert.equal(operation.idempotency, 'required')
  assert.deepEqual(operation.input.parse(sample.input), sample.input)
  assert.deepEqual(operation.output.parse(continueReceipt), continueReceipt)
  assert.deepEqual(operation.output.parse(receipt), receipt)
  assert.equal(operation.error, submitTaskOperation.error)
  assert.equal(continueTaskHttp.operation, operation)
  assert.equal(continueTaskHttp.method, continueHttp.method)
  assert.equal(continueTaskHttp.path, continueHttp.path)
  assert.equal(continueTaskHttp.successStatus, continueHttp.successStatus)
  assert.equal(continueTaskHttp.successStatus, submitTaskHttp.successStatus)
  assert.notEqual(continueTaskHttp.path, submitTaskHttp.path)

  const headers = continueTaskHttp.headers.parse(continueHttp.headers)
  assert.equal(headers['x-request-id'], sample.request_id)
  assert.equal(headers['idempotency-key'], sample.idempotency_key)
  const request = continueTaskRequestSchema.parse(sample)
  assert.deepEqual(request.input, sample.input)
  const ids = { request_id: sample.request_id, trace_id: 'trace-17' }
  const accepted = { ...ids, ok: true, data: continueReceipt }
  assert.deepEqual(continueTaskResponseSchema.parse(accepted), accepted)
  const denied = { ...ids, ok: false, error: accessDenied }
  assert.deepEqual(continueTaskResponseSchema.parse(denied), denied)
  assert.equal(continueTaskResponseSchema.safeParse({ ...accepted, error: accessDenied }).success, false)

  for (const [field, header] of [['request_id', 'x-request-id'], ['idempotency_key', 'idempotency-key']]) {
    assert.equal(continueTaskRequestSchema.parse(sample)[field], headers[header])
    for (const invalid of [undefined, '', ' ']) {
      assert.equal(continueTaskRequestSchema.safeParse({ ...sample, [field]: invalid }).success, false)
      assert.equal(continueTaskHttp.headers.safeParse({ ...headers, [header]: invalid }).success, false)
    }
  }
  for (const input of [
    { ...sample.input, workspace_id: 'W-3' }, { ...sample.input, owner_id: 'U-1' },
    { ...sample.input, expected_turn_id: undefined }, { ...sample.input, input_refs: ['/host/file'] },
  ]) {
    assert.equal(continueTaskRequestSchema.safeParse({ ...sample, input }).success, false)
  }
})

test('tasks.retry maps the same-turn retry command, headers and 202 acceptance to the retry endpoint', () => {
  const { taskRetry: sample, taskRetryHttp: http, taskRetryReceipt, receipt, accessDenied } = fixtures
  const operation = retryTaskOperation
  assert.equal(operation.name, sample.operation)
  assert.equal(operation.kind, 'command')
  assert.equal(operation.idempotency, 'required')
  assert.deepEqual(operation.input.parse(sample.input), sample.input)
  assert.deepEqual(operation.output.parse(taskRetryReceipt), taskRetryReceipt)
  // Retry receipts always name the queued attempt; old receipts without attempt_no are not retry receipts.
  assert.equal(operation.output.safeParse(receipt).success, false)
  assert.deepEqual(retryTaskReceiptSchema.parse(taskRetryReceipt), taskRetryReceipt)
  assert.equal(operation.error, submitTaskOperation.error)
  assert.equal(retryTaskHttp.operation, operation)
  assert.equal(retryTaskHttp.method, http.method)
  assert.equal(retryTaskHttp.path, http.path)
  assert.equal(retryTaskHttp.successStatus, http.successStatus)
  assert.equal(retryTaskHttp.successStatus, submitTaskHttp.successStatus)
  assert.notEqual(retryTaskHttp.path, continueTaskHttp.path)
  assert.notEqual(retryTaskHttp.path, submitTaskHttp.path)

  const headers = retryTaskHttp.headers.parse(http.headers)
  assert.equal(headers['x-request-id'], sample.request_id)
  assert.equal(headers['idempotency-key'], sample.idempotency_key)
  const request = retryTaskRequestSchema.parse(sample)
  assert.deepEqual(request.input, sample.input)
  const ids = { request_id: sample.request_id, trace_id: 'trace-17' }
  const accepted = { ...ids, ok: true, data: taskRetryReceipt }
  assert.deepEqual(retryTaskResponseSchema.parse(accepted), accepted)
  const denied = { ...ids, ok: false, error: accessDenied }
  assert.deepEqual(retryTaskResponseSchema.parse(denied), denied)
  assert.equal(retryTaskResponseSchema.safeParse({ ...accepted, error: accessDenied }).success, false)

  for (const [field, header] of [['request_id', 'x-request-id'], ['idempotency_key', 'idempotency-key']]) {
    assert.equal(retryTaskRequestSchema.parse(sample)[field], headers[header])
    for (const invalid of [undefined, '', ' ']) {
      assert.equal(retryTaskRequestSchema.safeParse({ ...sample, [field]: invalid }).success, false)
      assert.equal(retryTaskHttp.headers.safeParse({ ...headers, [header]: invalid }).success, false)
    }
  }
  for (const input of [
    { ...sample.input, session_id: 'S-17' }, { ...sample.input, owner_id: 'U-1' },
    { ...sample.input, turn_id: undefined }, { ...sample.input, execution_id: undefined },
    { ...sample.input, expected_revision: 0 }, { ...sample.input, reason: '   ' },
    { ...sample.input, reason: 'x'.repeat(1001) },
  ]) {
    assert.equal(retryTaskRequestSchema.safeParse({ ...sample, input }).success, false)
  }
  // The optional reason is trimmed and may be omitted.
  assert.equal(retryTaskOperation.input.parse({ ...sample.input, reason: '  重试  ' }).reason, '重试')
  const withoutReason = { ...sample.input }
  delete withoutReason.reason
  assert.deepEqual(retryTaskOperation.input.parse(withoutReason), withoutReason)
})

test('inputs.upload validates bounded files and returns immutable input references', () => {
  const { uploadInput, uploadResult, inputRef } = fixtures
  const operation = uploadInputsOperation
  assert.equal(operation.name, 'inputs.upload')
  assert.equal(operation.kind, 'command')
  assert.equal(operation.idempotency, 'required')
  assert.deepEqual(operation.input.parse(uploadInput), uploadInput)
  assert.deepEqual(operation.output.parse(uploadResult), uploadResult)
  assert.deepEqual(inputRefSchema.parse(inputRef), inputRef)
  assert.equal(inputRefSchema.safeParse({ ...inputRef, name: '  ' }).success, false)
  assert.equal(inputRefSchema.safeParse({ ...inputRef, version: 0 }).success, false)
  assert.equal(inputRefSchema.safeParse({ ...inputRef, media_type: '' }).success, false)
  assert.equal(inputRefSchema.safeParse({ ...inputRef, size_bytes: 1_000_000_001 }).success, false)
  assert.equal(inputRefSchema.safeParse({ ...inputRef, sha256: 'xyz' }).success, false)
  assert.equal(inputRefSchema.safeParse({ ...inputRef, expires_at: 'tomorrow' }).success, false)
  assert.equal(inputRefSchema.safeParse({ ...inputRef, path: 'C:/secret.txt' }).success, false)
  for (const bad of [
    { ...uploadInput, workspace_id: 'W 3' }, { ...uploadInput, files: [] },
    { ...uploadInput, files: Array.from({ length: 33 }, () => ({ name: 'a.txt', content_base64: 'aGVsbG8=' })) },
    { ...uploadInput, files: [{ name: '', content_base64: 'aGVsbG8=' }] },
    { ...uploadInput, files: [{ name: 'a.txt', content_base64: 'aGVsbG8=', path: 'C:/a.txt' }] },
    { ...uploadInput, owner_id: 'U-1' }, { ...uploadInput, object_ref: 'host/path' },
  ]) assert.equal(operation.input.safeParse(bad).success, false)
})

test('both transports require an attempt ID and an idempotency key', () => {
  const { submit, submitHttp } = fixtures
  const headers = submitTaskHttp.headers.parse(submitHttp.headers)
  for (const [field, header] of [['request_id', 'x-request-id'], ['idempotency_key', 'idempotency-key']]) {
    assert.equal(headers[header], submit[field])
    for (const invalid of [undefined, '', ' ']) {
      assert.equal(submitTaskRequestSchema.safeParse({ ...submit, [field]: invalid }).success, false)
      assert.equal(submitTaskHttp.headers.safeParse({ ...headers, [header]: invalid }).success, false)
    }
  }
})

test('tasks.context maps the read-only provenance query and its HTTP selectors', () => {
  const { taskContext, taskContextV1, accessDenied } = fixtures
  const operation = taskContextOperation
  assert.equal(operation.name, 'tasks.context')
  assert.equal(operation.kind, 'query')
  assert.equal(operation.idempotency, 'none')
  assert.deepEqual(operation.output.parse(taskContext), taskContext)
  assert.deepEqual(operation.output.parse(taskContextV1), taskContextV1)
  assert.equal(operation.error, submitTaskOperation.error)
  assert.equal(taskContextHttp.operation, operation)
  assert.equal(taskContextHttp.method, 'GET')
  assert.equal(taskContextHttp.path, '/api/v1/tasks/:task_id/context')
  assert.equal(taskContextHttp.successStatus, 200)
  assert.deepEqual(taskContextHttp.query.parse({ turn_id: 'U-2', execution_id: 'E-17' }), { turn_id: 'U-2', execution_id: 'E-17' })
  assert.equal(taskContextResultSchema.safeParse(taskContext).success, true)
  assert.equal(operation.error.safeParse(accessDenied).success, true)
  for (const bad of [{ turn_id: '' }, { execution_id: 'E 17' }, { task_id: 'T-17' }]) {
    assert.equal(taskContextHttp.query.safeParse(bad).success, false)
  }
})

test('identity contracts map the current query and role switch command to HTTP endpoints', () => {
  const { identitySwitchRole, identitySwitchRoleHttp, identityCurrent, identitySwitched } = fixtures
  assert.equal(contracts.identityCurrentHttp.operation, contracts.identityCurrentOperation)
  assert.equal(contracts.identityCurrentHttp.method, 'GET')
  assert.equal(contracts.identityCurrentHttp.path, '/api/v1/identity/current')
  assert.equal(contracts.identityCurrentHttp.successStatus, 200)
  assert.equal(contracts.switchRoleHttp.operation, contracts.switchRoleOperation)
  assert.equal(contracts.switchRoleHttp.method, identitySwitchRoleHttp.method)
  assert.equal(contracts.switchRoleHttp.path, identitySwitchRoleHttp.path)
  assert.equal(contracts.switchRoleHttp.successStatus, identitySwitchRoleHttp.successStatus)
  const headers = contracts.switchRoleHttp.headers.parse(identitySwitchRoleHttp.headers)
  assert.equal(headers['x-request-id'], identitySwitchRole.request_id)
  assert.equal(headers['idempotency-key'], identitySwitchRole.idempotency_key)
  assert.equal(contracts.identityCurrentOperation.output.safeParse(identityCurrent).success, true)
  assert.equal(contracts.switchRoleOperation.output.safeParse(identitySwitched).success, true)
  for (const [field, header] of [['request_id', 'x-request-id'], ['idempotency_key', 'idempotency-key']]) {
    assert.equal(contracts.switchRoleRequestSchema.parse(identitySwitchRole)[field], headers[header])
    for (const invalid of [undefined, '', ' ']) {
      assert.equal(contracts.switchRoleRequestSchema.safeParse({ ...identitySwitchRole, [field]: invalid }).success, false)
      assert.equal(contracts.switchRoleHttp.headers.safeParse({ ...headers, [header]: invalid }).success, false)
    }
  }
})

test('tools.list maps the read-only catalog query and policy decision vocabulary', () => {
  const { toolsList, toolsListHttp: http, toolPolicyDecision } = fixtures
  const operation = contracts.toolsListOperation
  assert.equal(operation.name, 'tools.list')
  assert.equal(operation.kind, 'query')
  assert.equal(operation.idempotency, 'none')
  assert.deepEqual(operation.input.parse({}), {})
  assert.equal(operation.input.safeParse({ query: 'fs' }).success, false)
  assert.equal(operation.input.safeParse({ status: 'enabled' }).success, false)
  assert.deepEqual(operation.output.parse(toolsList), toolsList)
  assert.equal(operation.error, contracts.submitTaskOperation.error)
  assert.equal(contracts.toolsListHttp.operation, operation)
  assert.equal(contracts.toolsListHttp.method, http.method)
  assert.equal(contracts.toolsListHttp.path, http.path)
  assert.equal(contracts.toolsListHttp.successStatus, http.successStatus)
  assert.deepEqual(contracts.toolPolicyDecisionSchema.parse(toolPolicyDecision), toolPolicyDecision)
  for (const [decision, reason] of [
    ['allow', 'allowed_workspace_operation'],
    ['deny', 'tool_not_registered'],
    ['deny', 'tool_disabled'],
    ['deny', 'tool_not_bound'],
    ['deny', 'invalid_arguments'],
    ['deny', 'path_outside_root'],
    ['deny', 'host_path_forbidden'],
    ['deny', 'symlink_forbidden'],
    ['deny', 'credential_field_forbidden'],
    ['deny', 'command_not_allowed'],
    ['deny', 'approval_unavailable'],
    ['deny', 'approval_timed_out'],
    ['deny', 'execution_stopped'],
    ['deny', 'worker_disconnected'],
    ['deny', 'default_deny'],
    ['require_approval', 'approval_required'],
  ]) {
    assert.equal(contracts.toolPolicyDecisionSchema.safeParse({
      ...toolPolicyDecision, decision, reason_code: reason,
    }).success, true, decision + '/' + reason)
  }
})

test('agent draft, publish, detail and lifecycle operations map to HTTP endpoints with command headers', () => {
  const headers = { 'x-request-id': 'req-agent-1', 'idempotency-key': 'key-agent-1' }
  const mappings = [
    [contracts.saveAgentDraftHttp, contracts.saveAgentDraftOperation, 'POST', '/api/v1/agents/drafts'],
    [contracts.discardAgentDraftHttp, contracts.discardAgentDraftOperation, 'POST', '/api/v1/agents/drafts/discard'],
    [contracts.publishAgentHttp, contracts.publishAgentOperation, 'POST', '/api/v1/agents/publish'],
    [contracts.getAgentHttp, contracts.getAgentOperation, 'GET', '/api/v1/agents/:agent_id'],
    [contracts.listAgentVersionsHttp, contracts.listAgentVersionsOperation, 'GET', '/api/v1/agents/:agent_id/versions'],
    [contracts.disableAgentHttp, contracts.disableAgentOperation, 'POST', '/api/v1/agents/:agent_id/disable'],
    [contracts.enableAgentHttp, contracts.enableAgentOperation, 'POST', '/api/v1/agents/:agent_id/enable'],
  ]
  for (const [http, operation, method, path] of mappings) {
    assert.equal(http.operation, operation)
    assert.equal(http.method, method)
    assert.equal(http.path, path)
    assert.equal(http.successStatus, 200)
  }
  for (const http of [
    contracts.saveAgentDraftHttp, contracts.discardAgentDraftHttp, contracts.publishAgentHttp,
    contracts.disableAgentHttp, contracts.enableAgentHttp,
  ]) {
    assert.deepEqual(http.headers.parse(headers), headers)
    for (const invalid of [{}, { ...headers, 'x-request-id': '' }, { ...headers, 'idempotency-key': '' }]) {
      assert.equal(http.headers.safeParse(invalid).success, false)
    }
  }
  assert.equal(contracts.getAgentHttp.params.parse({ agent_id: 'researcher' }).agent_id, 'researcher')
  assert.equal(contracts.getAgentHttp.params.safeParse({ agent_id: 'bad id' }).success, false)
  assert.deepEqual(contracts.getAgentHttp.query.parse({}), {})
  assert.equal(contracts.getAgentHttp.query.parse({ agent_version_id: 'research-v2' }).agent_version_id, 'research-v2')
  assert.equal(contracts.getAgentHttp.query.safeParse({ agent_id: 'researcher' }).success, false)
  for (const http of [contracts.disableAgentHttp, contracts.enableAgentHttp]) {
    assert.equal(http.params.safeParse({ agent_id: 'researcher' }).success, true)
    assert.equal(http.params.safeParse({ agent_id: 'researcher', expected_revision: 1 }).success, false)
  }
  assert.equal(contracts.listAgentVersionsHttp.params.safeParse({ agent_id: 'researcher' }).success, true)
  assert.deepEqual(contracts.listAgentVersionsHttp.query.parse({ limit: 2, cursor: 'research-v2' }), { limit: 2, cursor: 'research-v2' })
  assert.equal(contracts.listAgentVersionsHttp.query.safeParse({ limit: 0 }).success, false)
  assert.equal(contracts.listAgentVersionsHttp.query.safeParse({ agent_id: 'researcher' }).success, false)
})

test('agent runtime catalog operations map to HTTP endpoints with command headers', () => {
  const { catalogRuntimeOptionsHttp: optionsHttp, saveRuntimeProfileHttp: profileHttp } = contracts
  assert.equal(optionsHttp.operation, contracts.catalogRuntimeOptionsOperation)
  assert.equal(optionsHttp.method, 'GET')
  assert.equal(optionsHttp.path, '/api/v1/agents/runtime-options')
  assert.equal(optionsHttp.successStatus, 200)
  assert.deepEqual(optionsHttp.query.parse({}), {})
  assert.equal(optionsHttp.query.safeParse({ status: 'enabled' }).success, false)

  assert.equal(profileHttp.operation, contracts.saveRuntimeProfileOperation)
  assert.equal(profileHttp.method, 'POST')
  assert.equal(profileHttp.path, '/api/v1/agents/runtime-profiles')
  assert.equal(profileHttp.successStatus, 200)
  const headers = { 'x-request-id': 'req-profile-1', 'idempotency-key': 'key-profile-1' }
  assert.deepEqual(profileHttp.headers.parse(headers), headers)
  for (const invalid of [{}, { ...headers, 'x-request-id': '' }, { ...headers, 'idempotency-key': '' }]) {
    assert.equal(profileHttp.headers.safeParse(invalid).success, false)
  }
  assert.equal(contracts.saveRuntimeProfileOperation.input.parse(fixtures.runtimeProfileDraft).execution_timeout_ms, 300_000)
})
