import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  connectionLostMessage, describeCommandError, diagnosticSuffix, formatApiError, parseApiError, withDiagnostic,
} from '../../packages/react-app/dist/lib/command-error.js'

const apiError = (code, extra = {}) => ({
  code, phase: 'execution', message: '平台拒绝了请求。', diagnostic_id: 'diag-1', ...extra,
})

test('command errors keep one diagnostic format and classify uncertain replies', () => {
  assert.equal(withDiagnostic('失败。', 'diag-9'), '失败。 诊断编号 diag-9')

  const rejected = describeCommandError(apiError('REVISION_CONFLICT'))
  assert.equal(rejected.message, '平台拒绝了请求。 诊断编号 diag-1')
  assert.equal(rejected.uncertain, false)
  assert.equal(rejected.error?.code, 'REVISION_CONFLICT')

  const lookup = describeCommandError(apiError('PLATFORM_TIMEOUT', { next_action: 'lookup_request' }))
  assert.equal(lookup.uncertain, true)

  const transport = describeCommandError(new Error('socket closed'))
  assert.equal(transport.message, connectionLostMessage)
  assert.equal(transport.uncertain, true)
  assert.equal(transport.error, undefined)

  const checking = describeCommandError(apiError('REVISION_CONFLICT'), { checking: true })
  assert.equal(checking.uncertain, true)

  const custom = describeCommandError(undefined, { fallback: '无法读取。' })
  assert.equal(custom.message, '无法读取。')
})

test('api error parsing and formatting share one boundary', () => {
  const raw = apiError('ARTIFACT_UNAVAILABLE')
  assert.deepEqual(parseApiError(raw), raw)
  assert.equal(parseApiError(new Error('socket closed')), undefined)
  assert.equal(formatApiError(raw), '平台拒绝了请求。 诊断编号 diag-1')
  assert.equal(formatApiError(new Error('socket closed')), connectionLostMessage)
  assert.equal(formatApiError(raw, '备用文案。'), '平台拒绝了请求。 诊断编号 diag-1')

  const lookup = apiError('PLATFORM_TIMEOUT', { next_action: 'lookup_request' })
  assert.equal(formatApiError(lookup), '平台拒绝了请求。 诊断编号 diag-1')

  // Both display paths reuse the same suffix so an id-only notice and a full message cannot diverge.
  assert.equal(diagnosticSuffix('diag-7'), ' 诊断编号 diag-7')
  assert.equal(withDiagnostic('失败。', 'diag-7'), '失败。' + diagnosticSuffix('diag-7'))
})
