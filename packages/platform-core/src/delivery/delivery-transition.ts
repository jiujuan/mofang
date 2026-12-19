// Delivery completion rules: decide whether a verified artifact delivers the task and derive the writes.
import type { TaskReceipt } from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { NewEventRecord } from '../events/event-repo.js'
import type { DeliveryCompletionSource } from './deliveries-repo.js'

export interface DeliveryCompletionPlan {
  taskId: string
  executionId: string
  turnId: string
  sessionId: string
  now: number
  expected: { taskRevision: number; sessionSequence: number }
  task: { revision: number; updatedAt: number; result?: 'delivered' }
  updateTurn: boolean
  session: { lastSequence: number }
  event: NewEventRecord
}

export interface DeliveryCompletionInput {
  taskId: string
  executionId: string
  turnId: string
  sessionId: string
  item: TaskReceipt['delivery_items'][number]
  artifactId: string
  now: number
  eventId: string
}

export function planDeliveryCompletion(
  source: DeliveryCompletionSource, input: DeliveryCompletionInput,
): DeliveryCompletionPlan {
  const revision = source.revision + 1
  const sequence = source.lastSequence + 1
  const isLatestAttempt = source.attemptNo === source.latestAttemptNo
  // Only the latest attempt of the latest turn advances the task result; older deliveries still record events.
  const deliversTask = isLatestAttempt && source.turnNo === source.latestTurnNo
  return {
    taskId: input.taskId, executionId: input.executionId, turnId: input.turnId, sessionId: input.sessionId,
    now: input.now,
    expected: { taskRevision: source.revision, sessionSequence: source.lastSequence },
    task: { revision, updatedAt: input.now, ...(deliversTask ? { result: 'delivered' as const } : {}) },
    updateTurn: isLatestAttempt,
    session: { lastSequence: sequence },
    event: {
      id: input.eventId, sessionId: input.sessionId, executionId: input.executionId, turnId: input.turnId,
      attemptNo: source.attemptNo, sequence, taskRevision: revision, eventVersion: 1,
      eventType: 'delivery.updated', source: 'collector', sourceKey: input.eventId,
      payloadJson: JSON.stringify({ item: input.item, artifact_ids: [input.artifactId] }),
      occurredAt: input.now, receivedAt: input.now,
    },
  }
}

export function markDeliveryDelivered(tx: LocalTransaction, input: DeliveryCompletionInput): void {
  const source = tx.deliveries.completionSource(input)
  if (!source) throw new Error('Missing delivery execution')
  tx.deliveries.completeDelivery(planDeliveryCompletion(source, input))
}
