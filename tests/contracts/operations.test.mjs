import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  submitTaskHttp, submitTaskOperation, submitTaskRequestSchema,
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
