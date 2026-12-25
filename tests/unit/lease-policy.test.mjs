// Unit tests for pure lease renewal and release eligibility predicates.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canReleaseLease, canRenewLease } from '@mofang/platform-core/execution/lease-policy'

const now = 1_797_210_000_000

function makeLease(overrides = {}) {
  return {
    id: 'lease-1', executionId: 'exec-1', workerId: 'worker-1', epoch: 1,
    claimedAt: now - 10_000, heartbeatAt: now - 5_000, expiresAt: now + 50_000,
    releasedAt: null, ...overrides,
  }
}

test('lease eligibility predicates reject undefined and already-released leases', () => {
  assert.equal(canRenewLease(undefined), false)
  assert.equal(canReleaseLease(undefined), false)
  const released = makeLease({ releasedAt: now - 1_000 })
  assert.equal(canRenewLease(released), false)
  assert.equal(canReleaseLease(released), false)
})

test('unreleased leases allow renewal and release even after expiresAt passes', () => {
  const live = makeLease()
  assert.equal(canRenewLease(live), true)
  assert.equal(canReleaseLease(live), true)

  const expiredButUnreleased = makeLease({ expiresAt: now - 60_000 })
  assert.equal(canRenewLease(expiredButUnreleased), true)
  assert.equal(canReleaseLease(expiredButUnreleased), true)
})
