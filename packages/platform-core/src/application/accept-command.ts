import type { LocalTransaction } from '../dependencies.js'
import { PlatformError } from './platform-error.js'

interface CommandIntent {
  actorId: string
  operation: string
  idempotencyKey: string
  requestHash: string
}

export function acceptCommand<Result>(
  requests: LocalTransaction['requests'], intent: CommandIntent, clock: () => number, newId: () => string,
  load: (resourceId: string) => Result,
  apply: (now: number) => { resourceId: string; result: Result },
) {
  const previous = requests.find(intent.actorId, intent.operation, intent.idempotencyKey)
  if (previous) {
    const result = load(previous.resourceId)
    if (previous.requestHash !== intent.requestHash) throw new PlatformError('KEY_CONFLICT')
    return result
  }
  const acceptedAt = clock()
  const { resourceId, result } = apply(acceptedAt)
  requests.add({ ...intent, id: newId(), resourceId, acceptedAt, receiptJson: JSON.stringify(result) })
  return result
}
