// Pure delivery policy helpers: filename/media-type rules, retry eligibility and attempt result projection.
import type { DeliveryList } from '@mofang/contracts/public'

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
