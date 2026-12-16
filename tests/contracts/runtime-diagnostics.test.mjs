import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as api from '../../packages/contracts/dist/public/index.js'
import v1 from '../fixtures/contracts/v1.json' with { type: 'json' }

const entry = v1.runtimeDiagnostics.entries[0]

test('runtime.diagnostics selectors accept exactly one lookup key with no extra fields', () => {
  assert.deepEqual(api.runtimeDiagnosticsOperation.input.parse({ diagnostic_id: 'diag-17' }), { diagnostic_id: 'diag-17' })
  assert.deepEqual(api.runtimeDiagnosticsOperation.input.parse({ instance_id: 'instance-17' }), { instance_id: 'instance-17' })
  for (const input of [
    {}, { diagnostic_id: 'diag-17', instance_id: 'instance-17' },
    { diagnostic_id: ' ' }, { instance_id: 'C:/host/path' },
    { diagnostic_id: 'diag-17', task_id: 'T-17' },
  ]) assert.equal(api.runtimeDiagnosticsOperation.input.safeParse(input).success, false)
  assert.deepEqual(api.runtimeDiagnosticsQuerySchema.parse({ diagnostic_id: 'diag-17' }), { diagnostic_id: 'diag-17' })
  assert.equal(api.runtimeDiagnosticsQuerySchema.safeParse({}).success, false)
})

test('diagnostic summaries expose only whitelisted enums and fields', () => {
  assert.deepEqual(api.runtimeDiagnosticsResultSchema.parse(v1.runtimeDiagnostics), v1.runtimeDiagnostics)
  assert.deepEqual(api.runtimeDiagnosticsResultSchema.parse(v1.runtimeDiagnosticsEmpty), v1.runtimeDiagnosticsEmpty)
  assert.deepEqual(api.runtimeDiagnosticsResultSchema.parse(v1.runtimeDiagnosticsRestricted), v1.runtimeDiagnosticsRestricted)
  assert.equal(api.runtimeDiagnosticEntrySchema.safeParse({ ...entry, raw_log: 'stderr' }).success, false)
  assert.equal(api.runtimeDiagnosticEntrySchema.safeParse({ ...entry, startup_stage: 'spawned' }).success, false)
  assert.equal(api.runtimeDiagnosticEntrySchema.safeParse({ ...entry, error: { ...entry.error, code: 'ARBITRARY_CODE' } }).success, false)
  assert.equal(api.runtimeDiagnosticEntrySchema.safeParse({ ...entry, hints: { retryable: 'yes', restricted: false } }).success, false)
  assert.equal(api.runtimeDiagnosticEntrySchema.safeParse({ ...entry, error: { ...entry.error, failure_phase: 'startup' } }).success, false)
  assert.equal(api.runtimeDiagnosticsResultSchema.safeParse({ entries: Array.from({ length: 51 }, () => entry) }).success, false)
  assert.ok(api.runtimeDiagnosticCodes.includes('MODEL_ACCESS_RESTRICTED'))
  assert.ok(!api.runtimeDiagnosticCodes.includes('USER_MESSAGE'))
})

test('HTTP runtime diagnostics route is a read-only GET with fail-closed status mapping', () => {
  assert.equal(api.runtimeDiagnosticsHttp.operation.name, 'runtime.diagnostics')
  assert.equal(api.runtimeDiagnosticsHttp.operation.kind, 'query')
  assert.equal(api.runtimeDiagnosticsHttp.operation.idempotency, 'none')
  assert.equal(api.runtimeDiagnosticsHttp.method, 'GET')
  assert.equal(api.runtimeDiagnosticsHttp.path, '/api/v1/runtime/diagnostics')
  assert.equal(api.runtimeDiagnosticsHttp.successStatus, 200)
  assert.equal(api.runtimeDiagnosticsOperation.output.safeParse({ entries: [{ ...entry, task_result: 'delivered' }] }).success, false)
})
