// Pure delivery policy helpers: filename/media-type rules, retry eligibility and attempt result projection.
import { deliverySummarySchema, type DeliveryList } from '@mofang/contracts/public'
import type {
  DeliveryAttemptRecord, DeliveryItemRecord, DeliverySummarySourceRow, DeliveryVerificationOptions, ResultFailure,
  ResultSource, ResultSourceCandidate,
} from './deliveries-repo.js'

export const retryableDeliveryErrorCode = 'publish_failed'
export const validDeliveryNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** Map known delivery extensions to media types used by restricted preview selection. */
export function mediaTypeFor(name: string): string {
  const lower = name.toLowerCase()
  if (lower.endsWith('.md')) return 'text/markdown'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.tsv')) return 'text/tab-separated-values'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  return 'text/plain'
}

export function isRetryableFailedDelivery(
  failed: { id: string; status: string; errorCode: string | null },
  item: { status: string; reasonCode: string | null },
  latest: { id: string } | undefined,
): boolean {
  return failed.status === 'failed' && failed.errorCode === retryableDeliveryErrorCode &&
    item.status === 'transfer_failed' && item.reasonCode === failed.errorCode && latest?.id === failed.id
}

export function canStartManualRetry(
  currentItem: { status: string } | undefined,
  latest: { id: string } | undefined,
  failedId: string,
): boolean {
  return Boolean(currentItem && currentItem.status === 'transfer_failed' && latest?.id === failedId)
}

export function otherRequiredMissing(
  manifest: readonly { id: string; required: boolean; status: string }[],
  currentItemId: string,
): boolean {
  return manifest.some(item => item.id !== currentItemId && item.required && item.status !== 'verified')
}

export function attemptViewTaskResult(
  baseResult: DeliveryList['task_result'],
  isLatest: boolean,
  attemptItems: readonly { status: string }[],
): DeliveryList['task_result'] {
  // A verified retransmission recovers a historical delivery failure without rewriting its execution outcome.
  if (!isLatest && baseResult === 'delivery_failed' && attemptItems.some(item => item.status === 'verified')) {
    return 'delivered'
  }
  return baseResult
}

export function planDeliveryVerification(
  expectedStatuses: readonly DeliveryAttemptRecord['status'][],
): DeliveryVerificationOptions {
  return {
    expectedStatuses,
    validation: { utf8: true, digest_verified: true, size_verified: true },
  }
}

export function selectFinalizingTarget(manifest: readonly DeliveryItemRecord[]): DeliveryItemRecord | undefined {
  return manifest.find(item => item.itemKey === 'result') ?? (manifest.length === 1 ? manifest[0] : undefined)
}

export function finalizingMissingFailure(
  item: Pick<DeliveryItemRecord, 'id' | 'required'>,
  targetItemId: string | undefined,
  origin: ResultSource | undefined,
): ResultFailure | undefined {
  if (targetItemId === item.id && origin) return undefined
  return {
    status: 'missing',
    reason: item.required && targetItemId === item.id ? 'result_missing' : 'not_produced',
  }
}

export function isValidDeliveryName(name: string): boolean {
  return validDeliveryNamePattern.test(name)
}

export function attemptMatchesOrigin(
  attempt: Pick<DeliveryAttemptRecord, 'sourceEventId' | 'sha256'>,
  origin: ResultSource,
): boolean {
  return attempt.sourceEventId === origin.sourceEventId && attempt.sha256 === origin.sha256
}

export function finalizingFailureReason(
  origin: ResultSource | undefined,
  manifest: readonly { required: boolean }[],
  started: boolean,
): string | undefined {
  if (started) return undefined
  return !origin ? 'result_missing' : manifest.some(item => item.required)
    ? 'required_delivery_missing' : 'invalid_delivery_source'
}

export function selectDeliverySource(candidates: readonly ResultSourceCandidate[]): ResultSource | undefined {
  let winner: ResultSourceCandidate | undefined
  for (const candidate of candidates) {
    const eligible = candidate.eventType === 'runtime.finished' && candidate.eventOutcome === 'normal' &&
      candidate.evidence === 'settled_with_final_answer' && candidate.receiptOutcome === 'normal' &&
      candidate.linkedSourceEventId !== null && candidate.linkedSourceEventId === candidate.eventId
    if (!eligible) continue
    // Filter first, then keep the highest sequence; ties keep the first occurrence to match SQL desc-first ordering.
    if (!winner || candidate.sequence > winner.sequence) winner = candidate
  }
  if (!winner) return undefined
  if (typeof winner.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(winner.sha256)) return undefined
  return { executionId: winner.executionId, sourceEventId: winner.eventId, sha256: winner.sha256 }
}

export function projectDeliverySummary(row: DeliverySummarySourceRow): DeliveryList['items'][number] {
  const interrupted = row.rawStatus === 'pending' && row.executionFailurePhase === 'delivery'
  const status = interrupted
    ? (row.executionErrorCode === 'candidate_persistence_failed' ? 'invalid' : 'transfer_failed')
    : row.rawStatus
  const reason = interrupted ? row.executionErrorCode : row.rawReasonCode
  const retryable = status === 'transfer_failed' && row.executionState === 'Failed' &&
    row.executionFailurePhase === 'delivery' && row.executionErrorCode === 'publish_failed'
  return {
    ...deliverySummarySchema.parse({ key: row.key, required: row.required, status }),
    item_id: row.itemId, last_attempt_id: row.lastAttemptId, reason_code: reason, artifacts: row.artifacts,
    allowed_actions: row.artifacts.some(file => file.availability === 'available') ? ['preview', 'save_as']
      : retryable ? ['retry_delivery'] : [],
  }
}
