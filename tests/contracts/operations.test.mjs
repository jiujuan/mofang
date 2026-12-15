import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  continueTaskHttp, continueTaskOperation, continueTaskRequestSchema, continueTaskResponseSchema,
  inputRefSchema, submitTaskHttp, submitTaskOperation, submitTaskRequestSchema, uploadInputsOperation,
} from '../../packages/contracts/dist/public/index.js'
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
