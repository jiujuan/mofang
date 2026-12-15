import type { ArtifactPreview, DeliveryList, OperationInput, listDeliveriesOperation } from '@mofang/contracts/public'
import { PlatformError } from '../application/platform-error.js'
import type { LocalTransaction, RunTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import { resultName, type RegisteredResult, type ResultFailure, type ResultSource } from './deliveries-repo.js'

export class ResultFileError extends Error {
  constructor(readonly failure: ResultFailure) { super(failure.reason) }
}

interface ResultFiles {
  publish(source: ResultSource): number
  read(result: RegisteredResult): string
  discard(source: ResultSource): void
}

function member(tx: LocalTransaction, session: LocalSession) {
  const actor = authorizeLocalSession(tx.identity.account(), session)
  if (!actor) throw new PlatformError('SESSION_EXPIRED')
  return actor.actorId
}

export function createResultDelivery({ transaction, newId, clock, files }: {
  transaction: RunTransaction
  newId(): string
  clock(): number
  files: ResultFiles
}) {
  function available(tx: LocalTransaction, session: LocalSession, artifactId: string) {
    const actorId = member(tx, session)
    const file = tx.deliveries.findOwned(actorId, artifactId)
    if (!file || !tx.workspaces.findOwned(actorId, file.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
    if (file.availability !== 'available' || (file.expiresAt !== null && file.expiresAt <= clock())) {
      throw new PlatformError('ARTIFACT_UNAVAILABLE')
    }
    return file
  }

  return {
    finishPending() {
      const attempts = transaction(({ tasks, deliveries }) => {
        const started = []
        for (const row of tasks.occupied()) {
          if (row.execution.state !== 'Finalizing') continue
          const source = deliveries.source(row)
          const [item, extra] = deliveries.items(row)
          const existing = deliveries.attempt(row.execution.id)
          if (!source || !item?.required || item.key !== 'result' || extra ||
              (existing && (existing.itemId !== item.item_id || existing.taskId !== row.task.id ||
                existing.sourceEventId !== source.sourceEventId || existing.sha256 !== source.sha256))) {
            const failure = { status: 'invalid', reason: 'invalid_delivery_source' } as const
            const now = clock()
            if (existing) deliveries.fail(existing, failure, now)
            else deliveries.failUnstaged(row.task.id, failure)
            tasks.change(row, { state: 'Failed', phase: 'delivery', errorCode: failure.reason, now, eventId: newId() })
            continue
          }
          if (existing) {
            started.push(existing)
            continue
          }
          const initial = { ...source, id: newId(), taskId: row.task.id, itemId: item.item_id, createdAt: clock() }
          deliveries.begin(initial)
          started.push(initial)
        }
        return started
      })
      for (const attempt of attempts) {
        let outcome: { sizeBytes: number } | { failure: ResultFailure }
        try {
          outcome = { sizeBytes: files.publish(attempt) }
        } catch (error) {
          outcome = { failure: error instanceof ResultFileError ? error.failure : { status: 'transfer_failed', reason: 'publish_failed' } }
        }
        const committed = transaction(({ tasks, deliveries }) => {
          const row = tasks.execution(attempt.executionId)
          if (!row || row.execution.state !== 'Finalizing' ||
              deliveries.attempt(attempt.executionId)?.id !== attempt.id) return false
          const now = clock()
          const eventId = newId()
          if ('failure' in outcome) {
            deliveries.fail(attempt, outcome.failure, now)
            tasks.change(row, { state: 'Failed', phase: 'delivery', errorCode: outcome.failure.reason, now, eventId })
          } else {
            const id = newId()
            deliveries.verify(attempt, { id, now, sizeBytes: outcome.sizeBytes })
            tasks.change(row, { state: 'Succeeded', now, eventId, artifactId: id,
              item: { key: 'result', required: true, status: 'verified' } })
          }
          return true
        })
        if (committed) files.discard(attempt)
      }
    },

    listDeliveries(session: LocalSession, input: OperationInput<typeof listDeliveriesOperation>): DeliveryList {
      return transaction(tx => {
        const actorId = member(tx, session)
        const row = tx.tasks.findOwned(actorId, input.task_id)
        if (!row || !tx.workspaces.findOwned(actorId, row.task.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
        return {
          task_id: row.task.id, execution_id: row.execution.id,
          execution_state: row.execution.state as DeliveryList['execution_state'],
          task_result: row.task.result as DeliveryList['task_result'],
          runtime_outcome: row.execution.runtimeOutcome as DeliveryList['runtime_outcome'],
          failure_phase: row.execution.failurePhase as DeliveryList['failure_phase'],
          items: tx.deliveries.items(row),
        }
      })
    },

    authorizeArtifact(session: LocalSession, artifactId: string) {
      transaction(tx => { available(tx, session, artifactId) })
    },

    readArtifact(session: LocalSession, artifactId: string): ArtifactPreview {
      const file = transaction(tx => available(tx, session, artifactId))
      try {
        const text = files.read(file)
        return { name: resultName, size_bytes: file.sizeBytes, text }
      } catch {
        transaction(({ deliveries }) => { deliveries.markUnavailable(artifactId) })
        throw new PlatformError('ARTIFACT_UNAVAILABLE')
      }
    },
  }
}

export type ResultDelivery = ReturnType<typeof createResultDelivery>
