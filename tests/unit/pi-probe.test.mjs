import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareMagpieVersions, magpieVersionAllowed } from '../../tooling/probes/pi-rpc.mjs'
import { accessStatus } from '../../tooling/probes/pi-magpie.mjs'

test('Magpie version gate applies a numeric floor, explicit exclusions and format checks', () => {
  assert.equal(magpieVersionAllowed('0.1.6377'), false)
  assert.equal(magpieVersionAllowed('0.1.6378'), true)
  assert.equal(magpieVersionAllowed('0.1.6465'), true)
  assert.equal(magpieVersionAllowed('0.1.9999'), true)
  assert.equal(magpieVersionAllowed('0.1.9'), false)
  assert.equal(magpieVersionAllowed('not-a-version'), false)
  assert.equal(magpieVersionAllowed(undefined), false)
  // 数值逐段比较，避免字符串比较把 0.1.10 错判为低于 0.1.9。
  assert.equal(compareMagpieVersions('0.1.10', '0.1.9') > 0, true)
  assert.equal(magpieVersionAllowed('0.1.10', { minimumMagpieVersion: '0.1.9', excludedMagpieVersions: [] }), true)
  assert.equal(magpieVersionAllowed('0.1.6465', {
    minimumMagpieVersion: '0.1.6378', excludedMagpieVersions: ['0.1.6465'],
  }), false)
})

test('Magpie status distinguishes authentication, permission, rate, quota, and unavailable model', () => {
  assert.equal(accessStatus(401), 'authentication_failed')
  assert.equal(accessStatus(403), 'permission_denied')
  assert.equal(accessStatus(429), 'rate_limited')
  assert.equal(accessStatus(429, 'insufficient_quota'), 'quota_exhausted')
  assert.equal(accessStatus(402), 'quota_exhausted')
  assert.equal(accessStatus(404), 'model_unavailable')
  assert.equal(accessStatus(503, 'unrecognized'), 'request_failed')
})
