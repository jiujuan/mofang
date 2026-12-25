// Unit tests for pure delivery policy helpers: names, media types, retry eligibility and attempt views.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { markDeliveryDelivered } from '@mofang/platform-core'
import {
  attemptMatchesOrigin,
  attemptViewTaskResult,
  canStartManualRetry,
  finalizingFailureReason,
  finalizingMissingFailure,
  isRetryableFailedDelivery,
  isValidDeliveryName,
  mediaTypeFor,
  otherRequiredMissing,
  planDeliveryVerification,
  projectDeliverySummary,
  retryableDeliveryErrorCode,
  selectDeliverySource,
  selectFinalizingTarget,
  validDeliveryNamePattern,
} from '@mofang/platform-core/delivery/delivery-policy'

test('retry constants and validDeliveryNamePattern enforce exact boundaries', () => {
  assert.equal(retryableDeliveryErrorCode, 'publish_failed')
  assert.equal(validDeliveryNamePattern.source, /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.source)

  const cases = [
    { name: '', valid: false },
    { name: 'a', valid: true },
    { name: '0', valid: true },
    { name: '.hidden.md', valid: false },
    { name: '.', valid: false },
    { name: '-report.md', valid: false },
    { name: '_report.md', valid: false },
    { name: 'a'.repeat(128), valid: true },
    { name: 'a' + 'b'.repeat(127), valid: true },
    { name: 'a'.repeat(129), valid: false },
    { name: 'report.final_v2-1.md', valid: true },
    { name: 'has space.md', valid: false },
    { name: 'dir/file.md', valid: false },
    { name: '文件.md', valid: false },
  ]
  for (const { name, valid } of cases) {
    assert.equal(validDeliveryNamePattern.test(name), valid, JSON.stringify(name))
  }
})

test('mediaTypeFor maps supported suffixes case-insensitively and falls back to text/plain', () => {
  const cases = [
    ['summary.md', 'text/markdown'],
    ['SUMMARY.MD', 'text/markdown'],
    ['a.b.CsV', 'text/csv'],
    ['data.CSV', 'text/csv'],
    ['rows.TSV', 'text/tab-separated-values'],
    ['rows.tsv', 'text/tab-separated-values'],
    ['data.JSON', 'application/json'],
    ['config.json', 'application/json'],
    ['doc.PDF', 'application/pdf'],
    ['doc.pdf', 'application/pdf'],
    ['notes.txt', 'text/plain'],
    ['README', 'text/plain'],
    ['archive.md.bak', 'text/plain'],
  ]
  for (const [name, expected] of cases) {
    assert.equal(mediaTypeFor(name), expected, name)
  }
})

test('isRetryableFailedDelivery requires failed publish_failed attempt, matching transfer_failed item and latest id', () => {
  const baseFailed = { id: 'att-1', status: 'failed', errorCode: 'publish_failed' }
  const baseItem = { status: 'transfer_failed', reasonCode: 'publish_failed' }
  const baseLatest = { id: 'att-1' }

  const cases = [
    { label: 'all match', failed: baseFailed, item: baseItem, latest: baseLatest, expected: true },
    { label: 'attempt uploading', failed: { ...baseFailed, status: 'uploading' }, item: baseItem, latest: baseLatest, expected: false },
    { label: 'attempt verified', failed: { ...baseFailed, status: 'verified' }, item: baseItem, latest: baseLatest, expected: false },
    { label: 'non-publish errorCode', failed: { ...baseFailed, errorCode: 'candidate_persistence_failed' }, item: baseItem, latest: baseLatest, expected: false },
    { label: 'null errorCode', failed: { ...baseFailed, errorCode: null }, item: { ...baseItem, reasonCode: null }, latest: baseLatest, expected: false },
    { label: 'item not transfer_failed', failed: baseFailed, item: { ...baseItem, status: 'invalid' }, latest: baseLatest, expected: false },
    { label: 'item reasonCode differs from attempt errorCode', failed: baseFailed, item: { ...baseItem, reasonCode: 'other_reason' }, latest: baseLatest, expected: false },
    { label: 'item reasonCode null', failed: baseFailed, item: { ...baseItem, reasonCode: null }, latest: baseLatest, expected: false },
    { label: 'latest attempt missing', failed: baseFailed, item: baseItem, latest: undefined, expected: false },
    { label: 'not the latest attempt', failed: baseFailed, item: baseItem, latest: { id: 'att-2' }, expected: false },
  ]
  for (const { label, failed, item, latest, expected } of cases) {
    assert.equal(isRetryableFailedDelivery(failed, item, latest), expected, label)
  }
})

test('canStartManualRetry checks item transfer_failed status and latest attempt id', () => {
  const cases = [
    { currentItem: undefined, latest: { id: 'att-1' }, failedId: 'att-1', expected: false },
    { currentItem: { status: 'verified' }, latest: { id: 'att-1' }, failedId: 'att-1', expected: false },
    { currentItem: { status: 'missing' }, latest: { id: 'att-1' }, failedId: 'att-1', expected: false },
    { currentItem: { status: 'transfer_failed' }, latest: undefined, failedId: 'att-1', expected: false },
    { currentItem: { status: 'transfer_failed' }, latest: { id: 'att-2' }, failedId: 'att-1', expected: false },
    { currentItem: { status: 'transfer_failed' }, latest: { id: 'att-1' }, failedId: 'att-1', expected: true },
  ]
  for (const { currentItem, latest, failedId, expected } of cases) {
    assert.equal(canStartManualRetry(currentItem, latest, failedId), expected)
  }
})

test('otherRequiredMissing ignores self and non-required or verified items', () => {
  const currentId = 'item-self'
  const cases = [
    { manifest: [], expected: false },
    { manifest: [{ id: currentId, required: true, status: 'transferring' }], expected: false },
    { manifest: [{ id: 'other-1', required: false, status: 'missing' }], expected: false },
    { manifest: [{ id: 'other-1', required: true, status: 'verified' }], expected: false },
    { manifest: [{ id: 'other-1', required: true, status: 'transferring' }], expected: true },
    { manifest: [{ id: 'other-1', required: true, status: 'missing' }], expected: true },
    {
      manifest: [
        { id: currentId, required: true, status: 'verified' },
        { id: 'other-1', required: true, status: 'verified' },
        { id: 'other-2', required: true, status: 'failed' },
      ],
      expected: true,
    },
  ]
  for (const { manifest, expected } of cases) {
    assert.equal(otherRequiredMissing(manifest, currentId), expected)
  }
})

test('attemptViewTaskResult overrides only non-latest delivery_failed attempts with verified items', () => {
  const cases = [
    { base: 'delivery_failed', isLatest: true, items: [{ status: 'verified' }], expected: 'delivery_failed' },
    { base: 'delivery_failed', isLatest: false, items: [{ status: 'failed' }, { status: 'verified' }], expected: 'delivered' },
    { base: 'delivery_failed', isLatest: false, items: [{ status: 'failed' }, { status: 'transferring' }], expected: 'delivery_failed' },
    { base: 'delivery_failed', isLatest: false, items: [], expected: 'delivery_failed' },
    { base: 'execution_failed', isLatest: false, items: [{ status: 'verified' }], expected: 'execution_failed' },
    { base: 'cancelled', isLatest: false, items: [{ status: 'verified' }], expected: 'cancelled' },
    { base: 'delivered', isLatest: false, items: [{ status: 'verified' }], expected: 'delivered' },
    { base: 'pending', isLatest: true, items: [], expected: 'pending' },
  ]
  for (const { base, isLatest, items, expected } of cases) {
    assert.equal(attemptViewTaskResult(base, isLatest, items), expected)
  }
})

const expectedSummaryKeys = [
  'key', 'required', 'status', 'item_id', 'last_attempt_id', 'reason_code', 'artifacts', 'allowed_actions',
].sort()

function makeArtifact(availability) {
  return {
    artifact_id: 'art-1', name: 'result.md', media_type: 'text/markdown', size_bytes: 12,
    sha256: 'b'.repeat(64), availability, expires_at: null, turn_id: 'turn-1', execution_id: 'exec-1',
    agent_version_id: 'agent-1', context_snapshot_id: 'snap-1', source_event_id: 'ev-1', source_message_id: null,
  }
}

function makeSummaryRow(overrides = {}) {
  return {
    itemId: 'item-1', key: 'result', required: true, rawStatus: 'pending',
    rawReasonCode: 'item_original_reason', executionState: 'Failed',
    executionFailurePhase: 'delivery', executionErrorCode: 'publish_failed',
    lastAttemptId: 'att-1', artifacts: [], ...overrides,
  }
}

test('projectDeliverySummary covers interrupted x errorCode x executionState x artifact availability matrix', () => {
  const errorCodes = ['candidate_persistence_failed', 'publish_failed', 'other_code']
  const executionStates = ['Failed', 'Running', 'Succeeded']
  const failurePhases = ['delivery', null]
  const artifactSets = [[], [makeArtifact('expired')], [makeArtifact('available')]]

  for (const interruptedBase of [true, false]) {
    for (const executionErrorCode of errorCodes) {
      for (const executionState of executionStates) {
        for (const failurePhase of failurePhases) {
          for (const artifacts of artifactSets) {
            const row = makeSummaryRow({
              rawStatus: interruptedBase ? 'pending' : 'transfer_failed',
              rawReasonCode: 'item_raw_reason',
              executionFailurePhase: failurePhase, executionErrorCode, executionState, artifacts,
            })
            const out = projectDeliverySummary(row)
            assert.deepEqual(Object.keys(out).sort(), expectedSummaryKeys)

            const interrupted = interruptedBase && failurePhase === 'delivery'
            const expectedStatus = interrupted
              ? (executionErrorCode === 'candidate_persistence_failed' ? 'invalid' : 'transfer_failed')
              : row.rawStatus
            const expectedReason = interrupted ? executionErrorCode : row.rawReasonCode
            const retryable = expectedStatus === 'transfer_failed' && executionState === 'Failed' &&
              failurePhase === 'delivery' && executionErrorCode === 'publish_failed'
            const hasAvailable = artifacts.some(file => file.availability === 'available')
            const expectedActions = hasAvailable ? ['preview', 'save_as'] : retryable ? ['retry_delivery'] : []

            assert.equal(out.status, expectedStatus)
            assert.equal(out.reason_code, expectedReason)
            assert.deepEqual(out.allowed_actions, expectedActions)
            assert.equal(out.item_id, 'item-1')
            assert.equal(out.key, 'result')
            assert.equal(out.required, true)
            assert.equal(out.last_attempt_id, 'att-1')
            assert.deepEqual(out.artifacts, artifacts)
          }
        }
      }
    }
  }
})

test('projectDeliverySummary keeps non-interrupted raw status and passes Zod schema validation unchanged', () => {
  // Non-pending statuses never take the interrupted branch even with delivery failurePhase.
  const verified = projectDeliverySummary(makeSummaryRow({ rawStatus: 'verified', rawReasonCode: null }))
  assert.equal(verified.status, 'verified')
  assert.equal(verified.reason_code, null)
  assert.deepEqual(verified.allowed_actions, [])

  // Pending outside delivery failure phase stays pending with raw reason, never retryable.
  const pendingRuntime = projectDeliverySummary(makeSummaryRow({
    rawStatus: 'pending', executionFailurePhase: 'runtime', executionErrorCode: 'publish_failed',
  }))
  assert.equal(pendingRuntime.status, 'pending')
  assert.equal(pendingRuntime.reason_code, 'item_original_reason')
  assert.deepEqual(pendingRuntime.allowed_actions, [])

  // transfer_failed status with non-publish_failed execution error is not retryable without artifacts.
  const nonPublish = projectDeliverySummary(makeSummaryRow({
    rawStatus: 'transfer_failed', rawReasonCode: 'candidate_persistence_failed',
    executionErrorCode: 'candidate_persistence_failed',
  }))
  assert.deepEqual(nonPublish.allowed_actions, [])

  // Zod schema parse still rejects an invalid key instead of silently passing it through.
  assert.throws(() => projectDeliverySummary(makeSummaryRow({ key: '' })))
})

test('planDeliveryVerification carries expected statuses and explicit validation facts', () => {
  assert.deepEqual(planDeliveryVerification(['queued', 'uploading']), {
    expectedStatuses: ['queued', 'uploading'],
    validation: { utf8: true, digest_verified: true, size_verified: true },
  })
  assert.deepEqual(planDeliveryVerification([]), {
    expectedStatuses: [],
    validation: { utf8: true, digest_verified: true, size_verified: true },
  })
})

test('markDeliveryDelivered rejects non-verified items before touching completion state', () => {
  const base = {
    taskId: 'task-1', executionId: 'exec-1', turnId: 'turn-1', sessionId: 'session-1',
    artifactId: 'art-1', now: 1, eventId: 'ev-1',
  }
  const guardedTx = { deliveries: {
    completionSource() { throw new Error('must not query completion source') },
    completeDelivery() { throw new Error('must not write') },
  } }
  assert.throws(() => markDeliveryDelivered(guardedTx, {
    ...base, item: { key: 'result', required: true, status: 'pending' },
  }), /Delivery item not verified/)
  assert.throws(() => markDeliveryDelivered({ deliveries: {
    completionSource: () => undefined,
    completeDelivery() { throw new Error('must not write') },
  } }, {
    ...base, item: { key: 'result', required: true, status: 'verified' },
  }), /Missing delivery execution/)
})

function makeFinalizingItem(overrides = {}) {
  return {
    id: 'item-1', taskId: 'task-1', executionId: 'exec-1', itemKey: 'result', name: 'result.md',
    required: true, status: 'pending', reasonCode: null, ruleJson: '{}', revision: 1, ...overrides,
  }
}

test('selectFinalizingTarget prefers the result item, falls back to a sole item, else undefined', () => {
  const result = makeFinalizingItem({ id: 'item-result', itemKey: 'result' })
  const extra = makeFinalizingItem({ id: 'item-extra', itemKey: 'summary' })
  assert.equal(selectFinalizingTarget([extra, result]), result)
  assert.equal(selectFinalizingTarget([extra]), extra)
  assert.equal(selectFinalizingTarget([extra, makeFinalizingItem({ id: 'item-other', itemKey: 'notes' })]), undefined)
  assert.equal(selectFinalizingTarget([]), undefined)
})

test('finalizingMissingFailure reproduces the exact missing target and reason matrix', () => {
  const origin = { executionId: 'exec-1', sourceEventId: 'ev-1', sha256: 'a'.repeat(64) }
  const target = makeFinalizingItem({ id: 'item-target', required: true })
  const optionalTarget = makeFinalizingItem({ id: 'item-target', required: false })
  const other = makeFinalizingItem({ id: 'item-other', required: true })
  const optionalOther = makeFinalizingItem({ id: 'item-other', required: false })

  assert.equal(finalizingMissingFailure(target, 'item-target', origin), undefined)
  assert.equal(finalizingMissingFailure(optionalTarget, 'item-target', origin), undefined)
  assert.deepEqual(finalizingMissingFailure(target, 'item-target', undefined), {
    status: 'missing', reason: 'result_missing',
  })
  assert.deepEqual(finalizingMissingFailure(optionalTarget, 'item-target', undefined), {
    status: 'missing', reason: 'not_produced',
  })
  assert.deepEqual(finalizingMissingFailure(other, 'item-target', origin), {
    status: 'missing', reason: 'not_produced',
  })
  assert.deepEqual(finalizingMissingFailure(other, 'item-target', undefined), {
    status: 'missing', reason: 'not_produced',
  })
  assert.deepEqual(finalizingMissingFailure(other, undefined, origin), {
    status: 'missing', reason: 'not_produced',
  })
  assert.deepEqual(finalizingMissingFailure(other, undefined, undefined), {
    status: 'missing', reason: 'not_produced',
  })
  assert.deepEqual(finalizingMissingFailure(optionalOther, undefined, undefined), {
    status: 'missing', reason: 'not_produced',
  })
})

test('isValidDeliveryName and attemptMatchesOrigin delegate to the exact filename and source rules', () => {
  assert.equal(isValidDeliveryName('result.md'), true)
  assert.equal(isValidDeliveryName('a'.repeat(128)), true)
  assert.equal(isValidDeliveryName('a'.repeat(129)), false)
  assert.equal(isValidDeliveryName(''), false)
  assert.equal(isValidDeliveryName('.hidden.md'), false)
  assert.equal(isValidDeliveryName('-bad.md'), false)

  const origin = { executionId: 'exec-1', sourceEventId: 'ev-1', sha256: 'a'.repeat(64) }
  assert.equal(attemptMatchesOrigin({ sourceEventId: 'ev-1', sha256: 'a'.repeat(64) }, origin), true)
  assert.equal(attemptMatchesOrigin({ sourceEventId: 'ev-2', sha256: 'a'.repeat(64) }, origin), false)
  assert.equal(attemptMatchesOrigin({ sourceEventId: 'ev-1', sha256: 'b'.repeat(64) }, origin), false)
  assert.equal(attemptMatchesOrigin({ sourceEventId: 'ev-2', sha256: 'b'.repeat(64) }, origin), false)
})

test('finalizingFailureReason returns undefined when started and derives the exact failure reason otherwise', () => {
  const origin = { executionId: 'exec-1', sourceEventId: 'ev-1', sha256: 'a'.repeat(64) }
  assert.equal(finalizingFailureReason(origin, [{ required: true }], true), undefined)
  assert.equal(finalizingFailureReason(undefined, [{ required: true }], true), undefined)
  assert.equal(finalizingFailureReason(undefined, [{ required: true }], false), 'result_missing')
  assert.equal(finalizingFailureReason(undefined, [], false), 'result_missing')
  assert.equal(finalizingFailureReason(origin, [{ required: false }, { required: true }], false), 'required_delivery_missing')
  assert.equal(finalizingFailureReason(origin, [{ required: false }], false), 'invalid_delivery_source')
  assert.equal(finalizingFailureReason(origin, [], false), 'invalid_delivery_source')
})

function makeSourceCandidate(overrides = {}) {
  return {
    executionId: 'exec-1', eventId: 'ev-1', sequence: 10, eventType: 'runtime.finished',
    eventOutcome: 'normal', linkedSourceEventId: 'ev-1', evidence: 'settled_with_final_answer',
    receiptOutcome: 'normal', sha256: 'a'.repeat(64), ...overrides,
  }
}

test('selectDeliverySource filters every eligibility condition before choosing the highest sequence', () => {
  const valid = makeSourceCandidate()
  assert.deepEqual(selectDeliverySource([valid]), {
    executionId: 'exec-1', sourceEventId: 'ev-1', sha256: 'a'.repeat(64),
  })
  assert.equal(selectDeliverySource([]), undefined)

  const rejected = [
    { label: 'wrong eventType', overrides: { eventType: 'runtime.started' } },
    { label: 'failed eventOutcome', overrides: { eventOutcome: 'failed' } },
    { label: 'null eventOutcome', overrides: { eventOutcome: null } },
    { label: 'wrong evidence', overrides: { evidence: 'settled_with_failure' } },
    { label: 'null evidence', overrides: { evidence: null } },
    { label: 'wrong receiptOutcome', overrides: { receiptOutcome: 'failed' } },
    { label: 'null receiptOutcome', overrides: { receiptOutcome: null } },
    { label: 'null linkedSourceEventId', overrides: { linkedSourceEventId: null } },
    { label: 'linkedSourceEventId mismatch', overrides: { linkedSourceEventId: 'ev-other' } },
  ]
  for (const { label, overrides } of rejected) {
    assert.equal(selectDeliverySource([makeSourceCandidate(overrides)]), undefined, label)
  }

  // Ineligible higher sequence is skipped; the highest eligible sequence wins regardless of input order.
  const shuffled = [
    makeSourceCandidate({ eventId: 'ev-5', linkedSourceEventId: 'ev-5', sequence: 5, sha256: '1'.repeat(64) }),
    makeSourceCandidate({ eventId: 'ev-30', linkedSourceEventId: 'ev-30', sequence: 30, eventOutcome: 'failed' }),
    makeSourceCandidate({ eventId: 'ev-20', linkedSourceEventId: 'ev-20', sequence: 20, sha256: '2'.repeat(64) }),
    makeSourceCandidate({ eventId: 'ev-10', linkedSourceEventId: 'ev-10', sequence: 10, sha256: '3'.repeat(64) }),
  ]
  assert.deepEqual(selectDeliverySource(shuffled), {
    executionId: 'exec-1', sourceEventId: 'ev-20', sha256: '2'.repeat(64),
  })
})

test('selectDeliverySource never falls back when the highest eligible candidate has an invalid sha256', () => {
  const lowerValid = makeSourceCandidate({ eventId: 'ev-low', linkedSourceEventId: 'ev-low', sequence: 5 })
  const invalidDigests = ['', 'short', 'A'.repeat(64), 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), null]
  for (const sha256 of invalidDigests) {
    const topInvalid = makeSourceCandidate({
      eventId: 'ev-high', linkedSourceEventId: 'ev-high', sequence: 20, sha256,
    })
    assert.equal(selectDeliverySource([topInvalid, lowerValid]), undefined, JSON.stringify(sha256))
  }

  // Equal sequences keep the first occurrence to mirror SQL "ORDER BY sequence DESC LIMIT 1" row order.
  const tie = [
    makeSourceCandidate({ eventId: 'ev-a', linkedSourceEventId: 'ev-a', sequence: 10, sha256: 'c'.repeat(64) }),
    makeSourceCandidate({ eventId: 'ev-b', linkedSourceEventId: 'ev-b', sequence: 10, sha256: 'd'.repeat(64) }),
  ]
  assert.deepEqual(selectDeliverySource(tie), {
    executionId: 'exec-1', sourceEventId: 'ev-a', sha256: 'c'.repeat(64),
  })
})
