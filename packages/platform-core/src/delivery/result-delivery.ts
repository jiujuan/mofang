// Result delivery service: per-turn manifests, immutable artifacts, retry and provenance-aware downloads.
import {
  artifactPreviewLimits, deliveryAttemptSchema, deliveryListSchema, retryDeliveryOperation, type lookupRequestOperation,
  type artifactProvenanceOperation, type listDeliveriesOperation, type ArtifactPreview, type ArtifactProvenance,
  type CommandMetadata, type DeliveryAttempt, type DeliveryList, type DeliveryTurn, type DeliveryTurnAttempt,
  type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import { PlatformError } from '../kernel/errors.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { operationCapabilities } from '../identity/capabilities.js'
import { occupiedExecutionStates } from '../execution/state-machine.js'
import { transitionExecution } from '../execution/transition.js'
import { taskResultForExecution } from '../tasks/task.js'
import { PreviewLimitError, previewKindFor, previewLineCount, renderPreviewText } from './artifact-preview.js'
import { markDeliveryDelivered } from './delivery-transition.js'
import type { DeliveryItemRecord, NewAttempt, ResultFailure } from './deliveries-repo.js'
import type { ResultFileSource, ResultFileStore } from './result-file-store.js'

export interface ArtifactContent {
  name: string
  size_bytes: number
  text: string
}

type DeliverySource = ResultFileSource

function member(tx: LocalTransaction, session: LocalSession) {
  return requireLocalActor(tx.identity.account(), session, operationCapabilities['deliveries.list'])
}

function mediaTypeFor(name: string) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.md')) return 'text/markdown'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.tsv')) return 'text/tab-separated-values'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  return 'text/plain'
}

function sourceFor(executionId: string, sha256: string, sourceEventId: string, objectRef: string): DeliverySource {
  return { executionId, sha256, sourceEventId, objectRef }
}

const retryableFailure = 'publish_failed'

interface ResultDeliveryDeps extends ServiceDependencies {
  files: ResultFileStore
}

export function createResultDelivery({ transaction, newId, clock, hash, files }: ResultDeliveryDeps) {
  function available(tx: LocalTransaction, session: LocalSession, artifactId: string) {
    const actorId = member(tx, session).actorId
    const file = tx.deliveries.findOwned(actorId, artifactId)
    if (!file || !tx.workspaces.findOwned(actorId, file.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
    if (file.availability !== 'available' || (file.expiresAt !== null && file.expiresAt <= clock())) {
      throw new PlatformError('ARTIFACT_UNAVAILABLE')
    }
    return file
  }

  function attemptOutput(attempt: Pick<NewAttempt, 'id' | 'executionId' | 'itemId' | 'retryOf'>, status: string): DeliveryAttempt {
    return {
      execution_id: attempt.executionId, item_id: attempt.itemId,
      attempt_id: attempt.id, retry_of: attempt.retryOf ?? '', status,
    }
  }

  return {
    finishPending() {
      const planned = transaction(tx => {
        const { tasks, deliveries } = tx
        const actions: {
          row: NonNullable<ReturnType<LocalTransaction['tasks']['execution']>>
          item: DeliveryItemRecord
          attempt: NewAttempt
          source: DeliverySource
        }[] = []
        for (const occupied of tasks.occupied(occupiedExecutionStates)) {
          const row = tasks.execution(occupied.execution.id)
          if (!row || row.execution.state !== 'Finalizing') continue
          const manifest = deliveries.manifest(row.execution.id)
          const origin = deliveries.source(row)
          const target = manifest.find(item => item.itemKey === 'result')
            ?? (manifest.length === 1 ? manifest[0] : undefined)
          let started = false
          for (const item of manifest) {
            if (target?.id !== item.id || !origin) {
              deliveries.failItem(item.id, {
                status: 'missing', reason: item.required && target?.id === item.id ? 'result_missing' : 'not_produced',
              })
              continue
            }
            const objectRef = row.execution.id + '/' + item.name
            let attempt = deliveries.activeAttempt(row.execution.id, item.id)
            if (!attempt) {
              if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(item.name)) {
                deliveries.failItem(item.id, { status: 'invalid', reason: 'invalid_delivery_name' })
                continue
              }
              const nextNo = (deliveries.attempt(row.execution.id, item.id)?.attemptNo ?? 0) + 1
              const created: NewAttempt = {
                id: newId(), taskId: row.task.id, itemId: item.id, executionId: row.execution.id,
                sourceEventId: origin.sourceEventId, sourceFileId: item.id, sourceRef: objectRef,
                sha256: origin.sha256, attemptNo: nextNo, retryOf: null, triggerKind: 'initial',
                status: 'uploading', createdAt: clock(),
              }
              deliveries.addAttempt(created)
              deliveries.setItem(item.id, 'transferring', null)
              attempt = { ...created, createdAt: created.createdAt, finishedAt: null, errorCode: null }
            }
            if (attempt.sourceEventId !== origin.sourceEventId || attempt.sha256 !== origin.sha256) {
              deliveries.fail(attempt, { status: 'invalid', reason: 'invalid_delivery_source' }, clock())
              continue
            }
            const chosen: NewAttempt = {
              id: attempt.id, taskId: attempt.taskId, itemId: attempt.itemId, executionId: attempt.executionId,
              sourceEventId: attempt.sourceEventId, sourceFileId: attempt.sourceFileId, sourceRef: attempt.sourceRef,
              sha256: attempt.sha256, attemptNo: attempt.attemptNo, retryOf: attempt.retryOf,
              triggerKind: attempt.triggerKind, status: attempt.status, createdAt: attempt.createdAt,
            }
            actions.push({
              row, item, attempt: chosen,
              source: sourceFor(row.execution.id, chosen.sha256, chosen.sourceEventId, chosen.sourceRef),
            })
            started = true
          }
          if (!started) {
            const reason = !origin ? 'result_missing' : manifest.some(item => item.required)
              ? 'required_delivery_missing' : 'invalid_delivery_source'
            // Missing required or non-deliverable manifest fails this turn's delivery without touching later turns.
            transitionExecution(tx, row, { state: 'Failed', phase: 'delivery', errorCode: reason, now: clock(), eventId: newId() })
          }
        }
        return actions
      })
      for (const action of planned) {
        let outcome: { sizeBytes: number } | { failure: ResultFailure }
        try {
          const published = files.publish(action.source)
          outcome = published.ok ? { sizeBytes: published.sizeBytes } : { failure: published.failure }
        } catch {
          outcome = { failure: { status: 'transfer_failed', reason: retryableFailure } }
        }
        const artifactId = newId()
        const committed = transaction(tx => {
          const { tasks, deliveries } = tx
          const row = tasks.execution(action.attempt.executionId)
          const active = deliveries.activeAttempt(action.attempt.executionId, action.attempt.itemId)
          if (!row || row.execution.state !== 'Finalizing' || active?.id !== action.attempt.id) return undefined
          const now = clock()
          const manifest = deliveries.manifest(action.attempt.executionId)
          const otherRequiredMissing = manifest.some(item =>
            item.id !== action.attempt.itemId && item.required && item.status !== 'verified')
          const failure = 'failure' in outcome ? outcome.failure
            : otherRequiredMissing ? { status: 'missing' as const, reason: 'required_delivery_missing' } : undefined
          const verifiedSize = 'failure' in outcome ? 0 : outcome.sizeBytes
          if (failure) {
            deliveries.fail(action.attempt, failure, now)
            transitionExecution(tx, row, { state: 'Failed', phase: 'delivery', errorCode: failure.reason, now, eventId: newId() })
            return { failure }
          }
          deliveries.verify(action.attempt, {
            id: artifactId, now, sizeBytes: verifiedSize,
            name: action.item.name, mediaType: mediaTypeFor(action.item.name),
          })
          transitionExecution(tx, row, {
            state: 'Succeeded', now, eventId: newId(), artifactId,
            item: { key: action.item.itemKey, required: action.item.required, status: 'verified' },
          })
          return { failure: undefined }
        })
        if (committed) {
          // Transfer failures retain the sealed candidate for an authorized retry; invalid and verified runs discard it.
          if (!committed.failure || committed.failure.status !== 'transfer_failed') files.discard(action.source)
        }
      }
    },

    listDeliveries(session: LocalSession, input: OperationInput<typeof listDeliveriesOperation>): DeliveryList {
      return transaction(tx => {
        const actorId = member(tx, session).actorId
        const row = tx.tasks.findOwned(actorId, input.task_id)
        if (!row || !tx.workspaces.findOwned(actorId, row.task.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
        const turns = tx.deliveries.deliveryTurns(input.task_id)
        // Group every attempt under its turn so retries never overwrite the previous attempt's manifest.
        const byTurn = new Map<string, typeof turns>()
        for (const turn of turns) byTurn.set(turn.turnId, [...(byTurn.get(turn.turnId) ?? []), turn])
        const rendered: (DeliveryTurn & { agentVersionId: string })[] = [...byTurn.values()].map(attempts => {
          const latest = attempts.at(-1)!
          const items = tx.deliveries.itemsForExecution(latest.executionId)
          const attemptsView: DeliveryTurnAttempt[] = attempts.map(record => {
            const isLatest = record.executionId === latest.executionId
            const attemptItems = isLatest ? items : tx.deliveries.itemsForExecution(record.executionId)
            let result = isLatest ? record.taskResult : taskResultForExecution(record.executionState, record.failurePhase)
            // A verified retransmission recovers the delivery while preserving the execution's original failure.
            if (!isLatest && result === 'delivery_failed' && attemptItems.some(item => item.status === 'verified')) {
              result = 'delivered'
            }
            return {
              attempt_no: record.attemptNo, execution_id: record.executionId, task_result: result,
              runtime_outcome: record.runtimeOutcome, execution_state: record.executionState,
              failure_phase: record.failurePhase, items: attemptItems,
            }
          })
          return {
            turn_id: latest.turnId, turn_no: latest.turnNo, execution_id: latest.executionId,
            attempt_no: latest.attemptNo, task_result: latest.taskResult, runtime_outcome: latest.runtimeOutcome,
            execution_state: latest.executionState, failure_phase: latest.failurePhase,
            items, attempts: attemptsView, agentVersionId: latest.agentVersionId,
          }
        })
        const selected = input.execution_id
          ? rendered.find(turn => turn.attempts?.some(attempt => attempt.execution_id === input.execution_id))
          : rendered.at(-1)
        if (!selected) throw new PlatformError('RESOURCE_NOT_FOUND')
        const selectedAttempt = input.execution_id
          ? selected.attempts!.find(attempt => attempt.execution_id === input.execution_id)!
          : selected.attempts!.at(-1)!
        return deliveryListSchema.parse({
          task_id: row.task.id, turn_id: selected.turn_id, turn_no: selected.turn_no,
          execution_id: selectedAttempt.execution_id, task_result: selectedAttempt.task_result,
          runtime_outcome: selectedAttempt.runtime_outcome, execution_state: selectedAttempt.execution_state,
          failure_phase: selectedAttempt.failure_phase, items: selectedAttempt.items,
          turns: rendered.map(({ agentVersionId: _agentVersionId, ...turn }) => turn),
        })
      })
    },

    provenance(session: LocalSession, input: OperationInput<typeof artifactProvenanceOperation>): ArtifactProvenance {
      return transaction(tx => {
        const actorId = member(tx, session).actorId
        const record = tx.deliveries.provenance(actorId, input.artifact_id)
        if (!record) throw new PlatformError('RESOURCE_NOT_FOUND')
        const row = tx.tasks.findOwned(actorId, record.task_id)
        if (!row || !tx.workspaces.findOwned(actorId, row.task.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
        return record
      })
    },

    async retryDelivery(
      session: LocalSession, input: OperationInput<typeof retryDeliveryOperation>, metadata: CommandMetadata,
    ): Promise<OperationOutput<typeof retryDeliveryOperation>> {
      const requestHash = hash(JSON.stringify([input.execution_id, input.item_id, input.failed_attempt_id]))
      const prepared = transaction(tx => {
        const actor = member(tx, session)
        const actorId = actor.actorId
        const prior = tx.requests.find(actorId, retryDeliveryOperation.name, metadata.idempotency_key)
        if (prior) {
          if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
          return { kind: 'replay' as const, data: retryDeliveryOperation.output.parse(JSON.parse(prior.receiptJson)) }
        }
        const target = tx.deliveries.executionContext(actorId, input.execution_id)
        if (!target || !tx.workspaces.findOwned(actorId, target.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
        if (target.executionState !== 'Failed' || target.failurePhase !== 'delivery') {
          throw new PlatformError('RETRY_NOT_ALLOWED')
        }
        const item = tx.deliveries.item(input.execution_id, input.item_id)
        if (!item) throw new PlatformError('RESOURCE_NOT_FOUND')
        const failed = tx.deliveries.findAttempt(input.execution_id, input.failed_attempt_id)
        if (!failed) throw new PlatformError('RESOURCE_NOT_FOUND')
        const latest = tx.deliveries.attempt(input.execution_id, item.id)
        if (failed.itemId !== item.id || failed.status !== 'failed' || failed.errorCode !== retryableFailure ||
            item.status !== 'transfer_failed' || item.reasonCode !== failed.errorCode || latest?.id !== failed.id) {
          throw new PlatformError('RETRY_NOT_ALLOWED')
        }
        const active = tx.deliveries.activeAttempt(input.execution_id, item.id)
        if (active) {
          return { kind: 'existing' as const, data: {
            execution_id: input.execution_id, item_id: item.id, attempt_id: active.id,
            retry_of: active.retryOf ?? failed.id, status: active.status,
          } }
        }
        return { kind: 'new' as const, target, item, failed }
      })
      if (prepared.kind === 'replay' || prepared.kind === 'existing') return prepared.data

      const source = sourceFor(input.execution_id, prepared.failed.sha256, prepared.failed.sourceEventId, prepared.failed.sourceRef)
      try {
        files.verify(source)
      } catch {
        throw new PlatformError('SOURCE_UNAVAILABLE')
      }

      const started = transaction(tx => {
        const actorId = member(tx, session).actorId
        if (!tx.workspaces.findOwned(actorId, prepared.target.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
        const active = tx.deliveries.activeAttempt(input.execution_id, prepared.item.id)
        if (active) {
          return { kind: 'existing' as const, data: {
            execution_id: input.execution_id, item_id: prepared.item.id, attempt_id: active.id,
            retry_of: active.retryOf ?? prepared.failed.id, status: active.status,
          } }
        }
        const latest = tx.deliveries.attempt(input.execution_id, prepared.item.id)
        const currentItem = tx.deliveries.item(input.execution_id, prepared.item.id)
        if (!currentItem || currentItem.status !== 'transfer_failed' || latest?.id !== prepared.failed.id) {
          throw new PlatformError('RETRY_NOT_ALLOWED')
        }
        const attempt: NewAttempt = {
          id: newId(), taskId: prepared.target.taskId, itemId: prepared.item.id, executionId: input.execution_id,
          sourceEventId: prepared.failed.sourceEventId, sourceFileId: prepared.failed.sourceFileId,
          sourceRef: prepared.failed.sourceRef, sha256: prepared.failed.sha256,
          attemptNo: latest.attemptNo + 1, retryOf: latest.id, triggerKind: 'manual',
          status: 'uploading', createdAt: clock(),
        }
        tx.deliveries.addAttempt(attempt)
        tx.deliveries.setItem(prepared.item.id, 'transferring', null)
        return { kind: 'started' as const, attempt }
      })
      if (started.kind === 'existing') return started.data
      const attempt = started.attempt

      let outcome: { sizeBytes: number } | { failure: ResultFailure }
      try {
        const published = files.publish(source)
        outcome = published.ok ? { sizeBytes: published.sizeBytes } : { failure: published.failure }
      } catch {
        outcome = { failure: { status: 'transfer_failed', reason: retryableFailure } }
      }
      const artifactId = newId()
      const finished = transaction(tx => {
        const actor = member(tx, session)
        const actorId = actor.actorId
        const now = clock()
        const current = tx.deliveries.findAttempt(input.execution_id, attempt.id)
        if (!current || current.status !== 'uploading') throw new PlatformError('RETRY_NOT_ALLOWED')
        if ('failure' in outcome) {
          tx.deliveries.fail(attempt, outcome.failure, now)
          if (outcome.failure.status !== 'transfer_failed') return { kind: 'source_unavailable' as const }
          const output = attemptOutput(attempt, 'failed')
          tx.requests.add({
            id: newId(), actorId, role: actor.activeRole, operation: retryDeliveryOperation.name,
            idempotencyKey: metadata.idempotency_key, requestHash, resourceId: prepared.target.taskId,
            acceptedAt: now, receiptJson: JSON.stringify(output),
          })
          return { kind: 'done' as const, output }
        }
        tx.deliveries.verify(attempt, {
          id: artifactId, now, sizeBytes: outcome.sizeBytes,
          name: prepared.item.name, mediaType: mediaTypeFor(prepared.item.name),
        })
        markDeliveryDelivered(tx, {
          taskId: prepared.target.taskId, executionId: input.execution_id, turnId: prepared.target.turnId,
          sessionId: prepared.target.sessionId, item: {
            key: prepared.item.itemKey, required: prepared.item.required, status: 'verified',
          },
          artifactId, now, eventId: newId(),
        })
        const output = attemptOutput(attempt, 'verified')
        tx.requests.add({
          id: newId(), actorId, role: actor.activeRole, operation: retryDeliveryOperation.name,
          idempotencyKey: metadata.idempotency_key, requestHash, resourceId: prepared.target.taskId,
          acceptedAt: now, receiptJson: JSON.stringify(output),
        })
        return { kind: 'done' as const, output }
      })
      if (finished.kind === 'source_unavailable') {
        files.discard(source)
        throw new PlatformError('SOURCE_UNAVAILABLE')
      }
      if (!('failure' in outcome)) files.discard(source)
      return finished.output
    },

    lookupRetryRequest(
      session: LocalSession, input: OperationInput<typeof lookupRequestOperation>,
    ): OperationOutput<typeof lookupRequestOperation> {
      return transaction(tx => {
        const actorId = member(tx, session).actorId
        if (input.operation !== retryDeliveryOperation.name) throw new PlatformError('CAPABILITY_REQUIRED')
        const prior = tx.requests.find(actorId, retryDeliveryOperation.name, input.idempotency_key)
        if (!prior) return { status: 'not_found' } as const
        const row = tx.tasks.findOwned(actorId, prior.resourceId)
        if (!row || !tx.workspaces.findOwned(actorId, row.task.workspaceId)) return { status: 'not_found' } as const
        const attempt = deliveryAttemptSchema.parse(JSON.parse(prior.receiptJson)) as DeliveryAttempt
        return {
          status: 'found',
          resource: {
            operation: retryDeliveryOperation.name, task_id: row.task.id,
            execution_id: attempt.execution_id, item_id: attempt.item_id,
            attempt_id: attempt.attempt_id, status: attempt.status,
          },
        } as const
      })
    },

    authorizeArtifact(session: LocalSession, artifactId: string) {
      transaction(tx => { available(tx, session, artifactId) })
    },

    readArtifact(session: LocalSession, artifactId: string): ArtifactContent {
      const file = transaction(tx => available(tx, session, artifactId))
      try {
        const text = files.read(file)
        return { name: file.name, size_bytes: file.sizeBytes, text }
      } catch {
        transaction(({ deliveries }) => { deliveries.markUnavailable(artifactId) })
        throw new PlatformError('ARTIFACT_UNAVAILABLE')
      }
    },

    previewArtifact(session: LocalSession, artifactId: string): ArtifactPreview {
      const file = transaction(tx => available(tx, session, artifactId))
      const kind = previewKindFor(file.name, file.mediaType)
      if (!kind) throw new PlatformError('ARTIFACT_PREVIEW_UNSUPPORTED')
      if (file.sizeBytes > artifactPreviewLimits.maxBytes) throw new PlatformError('ARTIFACT_PREVIEW_TOO_LARGE')

      let raw: string
      try {
        raw = files.read(file)
      } catch {
        transaction(({ deliveries }) => { deliveries.markUnavailable(artifactId) })
        throw new PlatformError('ARTIFACT_UNAVAILABLE')
      }
      // Probe failures reject this preview only; the verified artifact stays available for download.
      let text: string
      try {
        text = renderPreviewText(kind, raw, { maxLines: artifactPreviewLimits.maxLines })
      } catch (error) {
        if (error instanceof PreviewLimitError) throw new PlatformError('ARTIFACT_PREVIEW_TOO_LARGE')
        throw new PlatformError('ARTIFACT_PREVIEW_UNSUPPORTED')
      }
      if (previewLineCount(text) > artifactPreviewLimits.maxLines) {
        throw new PlatformError('ARTIFACT_PREVIEW_TOO_LARGE')
      }
      return {
        name: file.name, size_bytes: file.sizeBytes, kind, text,
        limits: { max_bytes: artifactPreviewLimits.maxBytes, max_lines: artifactPreviewLimits.maxLines },
      }
    },
  }
}

export type ResultDelivery = ReturnType<typeof createResultDelivery>
