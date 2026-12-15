// Command idempotency helper: replays stored receipts or applies a new intent in the same transaction.
import type { LocalTransaction } from '../dependencies.js'
import { PlatformError } from './platform-error.js'

interface CommandIntent {
  actorId: string
  operation: string
  idempotencyKey: string
  requestHash: string
}

export interface StoredCommandIntent {
  requestHash: string
  receiptJson: string
}

export function acceptCommand<Result>(
  requests: LocalTransaction['requests'], intent: CommandIntent, clock: () => number, newId: () => string,
  load: (resourceId: string, previous: StoredCommandIntent) => Result,
  apply: (now: number) => { resourceId: string; result: Result },
) {
  const previous = requests.find(intent.actorId, intent.operation, intent.idempotencyKey)
  if (previous) {
    if (previous.requestHash !== intent.requestHash) throw new PlatformError('KEY_CONFLICT')
    return load(previous.resourceId, previous)
  }
  const acceptedAt = clock()
  const { resourceId, result } = apply(acceptedAt)
  requests.add({ ...intent, id: newId(), resourceId, acceptedAt, receiptJson: JSON.stringify(result) })
  return result
}
