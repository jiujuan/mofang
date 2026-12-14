import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accessStatus } from '../../tooling/probes/pi-magpie.mjs'

test('Magpie status distinguishes authentication, permission, rate, quota, and unavailable model', () => {
  assert.equal(accessStatus(401), 'authentication_failed')
  assert.equal(accessStatus(403), 'permission_denied')
  assert.equal(accessStatus(429), 'rate_limited')
  assert.equal(accessStatus(429, 'insufficient_quota'), 'quota_exhausted')
  assert.equal(accessStatus(402), 'quota_exhausted')
  assert.equal(accessStatus(404), 'model_unavailable')
  assert.equal(accessStatus(503, 'unrecognized'), 'request_failed')
})
