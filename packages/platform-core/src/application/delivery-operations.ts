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
import { PreviewProbeError, preparePreviewText, previewKindFor } from '../delivery/artifact-preview.js'
import {
  attemptViewTaskResult, canStartManualRetry, isRetryableFailedDelivery, mediaTypeFor, otherRequiredMissing,
  planDeliveryVerification, projectDeliverySummary, retryableDeliveryErrorCode, selectDeliverySource,
  validDeliveryNamePattern,
} from '../delivery/delivery-policy.js'
import { markDeliveryDelivered } from '../delivery/delivery-transition.js'
import type {
  DeliveryAttemptRecord, DeliveryItemRecord, NewAttempt, RegisteredResult, ResultFailure, RetryTargetRecord,
} from '../delivery/deliveries-repo.js'
import type { ResultFileSource, ResultFileStore } from '../delivery/result-file-store.js'

export interface ArtifactContent {
  name: string
  size_bytes: number
  text: string
}

type DeliverySource = ResultFileSource
type PublishOutcome = { sizeBytes: number } | { failure: ResultFailure }
type PlannedAction = {
  row: NonNullable<ReturnType<LocalTransaction['tasks']['execution']>>
  item: DeliveryItemRecord
  attempt: NewAttempt
  source: DeliverySource
}
type DeliveryTurns = ReturnType<LocalTransaction['deliveries']['deliveryTurns']>
type RenderedTurn = DeliveryTurn & { agentVersionId: string }
type PreparedRetry = {
  target: RetryTargetRecord
  item: DeliveryItemRecord
  failed: DeliveryAttemptRecord
}

interface ResultDeliveryDeps extends ServiceDependencies {
  files: ResultFileStore
}
type FinisherDeps = Pick<ResultDeliveryDeps, 'transaction' | 'newId' | 'clock' | 'files'>
type QueryDeps = Pick<ResultDeliveryDeps, 'transaction'>
type RetryDeps = Pick<ResultDeliveryDeps, 'transaction' | 'newId' | 'clock' | 'hash' | 'files'>
type ArtifactAccessDeps = Pick<ResultDeliveryDeps, 'transaction' | 'clock' | 'files'>

/** Authorize the session for delivery reads; all delivery and artifact operations share this gate. */
function member(tx: LocalTransaction, session: LocalSession) {
  return requireLocalActor(tx.identity.account(), session, operationCapabilities['deliveries.list'])
}

type DeliveryActor = ReturnType<typeof member>

/** Bind an immutable candidate to its execution, digest and sealed object reference. */
function sourceFor(executionId: string, sha256: string, sourceEventId: string, objectRef: string): DeliverySource {
  return { executionId, sha256, sourceEventId, objectRef }
}

/** Render an attempt as the public DTO; an initial attempt has no parent and uses an empty retry_of. */
function attemptOutput(attempt: Pick<NewAttempt, 'id' | 'executionId' | 'itemId' | 'retryOf'>, status: string): DeliveryAttempt {
  return {
    execution_id: attempt.executionId, item_id: attempt.itemId,
    attempt_id: attempt.id, retry_of: attempt.retryOf ?? '', status,
  }
}

/**
 * Normalize structured publish failures and thrown I/O errors into one outcome.
 * Thrown errors become a retryable transfer_failed so the sealed candidate stays available for manual retry.
 */
function publishSource(files: ResultFileStore, source: DeliverySource): PublishOutcome {
  try {
    const published = files.publish(source)
    return published.ok ? { sizeBytes: published.sizeBytes } : { failure: published.failure }
  } catch {
    return { failure: { status: 'transfer_failed', reason: retryableDeliveryErrorCode } }
  }
}

/** Persist the idempotency receipt inside the committing transaction so replay sees the same atomic decision. */
function recordRetryReceipt(
  tx: LocalTransaction,
  deps: Pick<RetryDeps, 'newId'>,
  options: {
    actor: DeliveryActor
    metadata: CommandMetadata
    requestHash: string
    resourceId: string
    output: DeliveryAttempt
    now: number
  },
): void {
  tx.requests.add({
    id: deps.newId(), actorId: options.actor.actorId, role: options.actor.activeRole,
    operation: retryDeliveryOperation.name,
    idempotencyKey: options.metadata.idempotency_key, requestHash: options.requestHash,
    resourceId: options.resourceId, acceptedAt: options.now, receiptJson: JSON.stringify(options.output),
  })
}

/**
 * Authorize an artifact for the actor and reject expired or missing physical state.
 * Foreign artifacts are reported as RESOURCE_NOT_FOUND so their existence is not disclosed.
 */
function available(
  deps: Pick<ArtifactAccessDeps, 'clock'>, tx: LocalTransaction, session: LocalSession, artifactId: string,
) {
  const actorId = member(tx, session).actorId
  const file = tx.deliveries.findOwned(actorId, artifactId)
  if (!file || !tx.workspaces.findOwned(actorId, file.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
  if (file.availability !== 'available' || (file.expiresAt !== null && file.expiresAt <= deps.clock())) {
    throw new PlatformError('ARTIFACT_UNAVAILABLE')
  }
  return file
}

/** Read artifact bytes and mark the row unavailable on I/O failure so subsequent requests fail fast. */
function readFileOrMarkUnavailable(deps: ArtifactAccessDeps, file: RegisteredResult, artifactId: string): string {
  try {
    return deps.files.read(file)
  } catch {
    deps.transaction(({ deliveries }) => { deliveries.markUnavailable(artifactId) })
    throw new PlatformError('ARTIFACT_UNAVAILABLE')
  }
}

/**
 * Plan one Finalizing execution's delivery actions inside the caller's transaction.
 * Manifest mutations commit with the plan; publication of the returned actions happens later, outside the transaction.
 */
function planFinalizingTurn(
  deps: Pick<FinisherDeps, 'newId' | 'clock'>, tx: LocalTransaction, row: PlannedAction['row'],
): PlannedAction[] {
  const { deliveries } = tx
  const actions: PlannedAction[] = []
  const manifest = deliveries.manifest(row.execution.id)
  const origin = selectDeliverySource(deliveries.sourceCandidates(row))
  const target = manifest.find(item => item.itemKey === 'result')
    ?? (manifest.length === 1 ? manifest[0] : undefined)
  let started = false
  for (const item of manifest) {
    if (target?.id !== item.id || !origin) {
      if (!deliveries.failItem({
        itemId: item.id, expectedRevision: item.revision,
        failure: { status: 'missing', reason: item.required && target?.id === item.id ? 'result_missing' : 'not_produced' },
      })) throw new Error('Stale delivery item')
      continue
    }
    const objectRef = row.execution.id + '/' + item.name
    let attempt = deliveries.activeAttempt(row.execution.id, item.id)
    if (!attempt) {
      if (!validDeliveryNamePattern.test(item.name)) {
        if (!deliveries.failItem({
          itemId: item.id, expectedRevision: item.revision,
          failure: { status: 'invalid', reason: 'invalid_delivery_name' },
        })) throw new Error('Stale delivery item')
        continue
      }
      const nextNo = (deliveries.attempt(row.execution.id, item.id)?.attemptNo ?? 0) + 1
      const created: NewAttempt = {
        id: deps.newId(), taskId: row.task.id, itemId: item.id, executionId: row.execution.id,
        sourceEventId: origin.sourceEventId, sourceFileId: item.id, sourceRef: objectRef,
        sha256: origin.sha256, attemptNo: nextNo, retryOf: null, triggerKind: 'initial',
        status: 'uploading', createdAt: deps.clock(),
      }
      deliveries.addAttempt(created)
      if (!deliveries.setItem({
        itemId: item.id, expectedRevision: item.revision, status: 'transferring', reasonCode: null,
      })) throw new Error('Stale delivery item')
      attempt = { ...created, createdAt: created.createdAt, finishedAt: null, errorCode: null }
    }
    if (attempt.sourceEventId !== origin.sourceEventId || attempt.sha256 !== origin.sha256) {
      if (!deliveries.fail(
        attempt, { status: 'invalid', reason: 'invalid_delivery_source' }, deps.clock(), ['queued', 'uploading'],
      )) throw new Error('Stale delivery attempt')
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
    transitionExecution(tx, row, { state: 'Failed', phase: 'delivery', errorCode: reason, now: deps.clock(), eventId: deps.newId() })
  }
  return actions
}

/**
 * Commit a published candidate's verification or failure, provided the execution is still Finalizing
 * and this attempt is still active. Returns undefined when a concurrent transition invalidated the plan.
 */
function commitPlannedDelivery(
  deps: Pick<FinisherDeps, 'transaction' | 'newId' | 'clock'>,
  action: PlannedAction, outcome: PublishOutcome, artifactId: string,
) {
  return deps.transaction(tx => {
    const { tasks, deliveries } = tx
    const row = tasks.execution(action.attempt.executionId)
    const active = deliveries.activeAttempt(action.attempt.executionId, action.attempt.itemId)
    if (!row || row.execution.state !== 'Finalizing' || active?.id !== action.attempt.id) return undefined
    const now = deps.clock()
    const manifest = deliveries.manifest(action.attempt.executionId)
    const otherMissing = otherRequiredMissing(manifest, action.attempt.itemId)
    const failure = 'failure' in outcome ? outcome.failure
      : otherMissing ? { status: 'missing' as const, reason: 'required_delivery_missing' } : undefined
    const verifiedSize = 'failure' in outcome ? 0 : outcome.sizeBytes
    if (failure) {
      if (!deliveries.fail(action.attempt, failure, now, ['queued', 'uploading'])) return undefined
      transitionExecution(tx, row, { state: 'Failed', phase: 'delivery', errorCode: failure.reason, now, eventId: deps.newId() })
      return { failure }
    }
    if (!deliveries.verify(action.attempt, {
      id: artifactId, now, sizeBytes: verifiedSize,
      name: action.item.name, mediaType: mediaTypeFor(action.item.name),
    }, planDeliveryVerification(['queued', 'uploading']))) return undefined
    transitionExecution(tx, row, {
      state: 'Succeeded', now, eventId: deps.newId(), artifactId,
      item: { key: action.item.itemKey, required: action.item.required, status: 'verified' },
    })
    return { failure: undefined }
  })
}

/** Owns automatic publication of Finalizing executions and the sealed-candidate cleanup policy. */
function createPendingDeliveryFinisher(deps: FinisherDeps) {
  return {
    /** Publish planned candidates outside the planning transaction, then commit each result in its own transaction. */
    finishPending() {
      const planned = deps.transaction(tx => {
        const actions: PlannedAction[] = []
        for (const occupied of tx.tasks.occupied(occupiedExecutionStates)) {
          const row = tx.tasks.execution(occupied.execution.id)
          if (!row || row.execution.state !== 'Finalizing') continue
          actions.push(...planFinalizingTurn(deps, tx, row))
        }
        return actions
      })
      for (const action of planned) {
        const outcome = publishSource(deps.files, action.source)
        const artifactId = deps.newId()
        const committed = commitPlannedDelivery(deps, action, outcome, artifactId)
        if (committed) {
          // Transfer failures retain the sealed candidate for an authorized retry; invalid and verified runs discard it.
          if (!committed.failure || committed.failure.status !== 'transfer_failed') deps.files.discard(action.source)
        }
      }
    },
  }
}

/** Assemble read-only per-turn and per-attempt views from delivery records. */
function renderDeliveryTurns(deliveries: LocalTransaction['deliveries'], turns: DeliveryTurns): RenderedTurn[] {
  // Group every attempt under its turn so retries never overwrite the previous attempt's manifest.
  const byTurn = new Map<string, DeliveryTurns>()
  for (const turn of turns) byTurn.set(turn.turnId, [...(byTurn.get(turn.turnId) ?? []), turn])
  return [...byTurn.values()].map(attempts => {
    const latest = attempts.at(-1)!
    const items = deliveries.itemsForExecution(latest.executionId).map(projectDeliverySummary)
    const attemptsView: DeliveryTurnAttempt[] = attempts.map(record => {
      const isLatest = record.executionId === latest.executionId
      const attemptItems = isLatest ? items
        : deliveries.itemsForExecution(record.executionId).map(projectDeliverySummary)
      const result = attemptViewTaskResult(
        isLatest ? record.taskResult : taskResultForExecution(record.executionState, record.failurePhase),
        isLatest, attemptItems,
      )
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
}

/** Select the requested execution's attempt view, or fall back to the latest turn and attempt. */
function selectDeliveryView(rendered: RenderedTurn[], executionId: string | undefined) {
  const selected = executionId
    ? rendered.find(turn => turn.attempts?.some(attempt => attempt.execution_id === executionId))
    : rendered.at(-1)
  if (!selected) throw new PlatformError('RESOURCE_NOT_FOUND')
  const selectedAttempt = executionId
    ? selected.attempts!.find(attempt => attempt.execution_id === executionId)!
    : selected.attempts!.at(-1)!
  return { selected, selectedAttempt }
}

/** Read-only delivery views; each query rechecks actor authorization inside its transaction. */
function createDeliveryQueries(deps: QueryDeps) {
  return {
    /** Return the task's delivery list with per-turn attempt history, optionally focused on one execution. */
    listDeliveries(session: LocalSession, input: OperationInput<typeof listDeliveriesOperation>): DeliveryList {
      return deps.transaction(tx => {
        const actorId = member(tx, session).actorId
        const row = tx.tasks.findOwned(actorId, input.task_id)
        if (!row || !tx.workspaces.findOwned(actorId, row.task.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
        const rendered = renderDeliveryTurns(tx.deliveries, tx.deliveries.deliveryTurns(input.task_id))
        const { selected, selectedAttempt } = selectDeliveryView(rendered, input.execution_id)
        return deliveryListSchema.parse({
          task_id: row.task.id, turn_id: selected.turn_id, turn_no: selected.turn_no,
          execution_id: selectedAttempt.execution_id, task_result: selectedAttempt.task_result,
          runtime_outcome: selectedAttempt.runtime_outcome, execution_state: selectedAttempt.execution_state,
          failure_phase: selectedAttempt.failure_phase, items: selectedAttempt.items,
          turns: rendered.map(({ agentVersionId: _agentVersionId, ...turn }) => turn),
        })
      })
    },

    /** Return the provenance chain only when the artifact and its owning task belong to the actor's workspace. */
    provenance(session: LocalSession, input: OperationInput<typeof artifactProvenanceOperation>): ArtifactProvenance {
      return deps.transaction(tx => {
        const actorId = member(tx, session).actorId
        const record = tx.deliveries.provenance(actorId, input.artifact_id)
        if (!record) throw new PlatformError('RESOURCE_NOT_FOUND')
        const row = tx.tasks.findOwned(actorId, record.task_id)
        if (!row || !tx.workspaces.findOwned(actorId, row.task.workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
        return record
      })
    },

    /** Resolve an accepted retry receipt by idempotency key, hiding foreign or missing tasks. */
    lookupRetryRequest(
      session: LocalSession, input: OperationInput<typeof lookupRequestOperation>,
    ): OperationOutput<typeof lookupRequestOperation> {
      return deps.transaction(tx => {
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
  }
}

/**
 * Replay an existing receipt or validate a retry request before touching the sealed source.
 * Only the latest failed attempt with a retryable publish_failed may be retried.
 */
function prepareRetryDelivery(
  tx: LocalTransaction, session: LocalSession,
  input: OperationInput<typeof retryDeliveryOperation>, metadata: CommandMetadata, requestHash: string,
) {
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
  if (failed.itemId !== item.id || !isRetryableFailedDelivery(failed, item, latest)) {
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
}

/**
 * Re-check ownership and attempt state after source verification, then create the retry attempt.
 * Returns the active attempt if a concurrent request already started one.
 */
function startRetryDelivery(
  deps: Pick<RetryDeps, 'newId' | 'clock'>, tx: LocalTransaction, session: LocalSession,
  input: OperationInput<typeof retryDeliveryOperation>, prepared: PreparedRetry,
) {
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
  if (!latest || !currentItem || !canStartManualRetry(currentItem, latest, prepared.failed.id)) {
    throw new PlatformError('RETRY_NOT_ALLOWED')
  }
  const attempt: NewAttempt = {
    id: deps.newId(), taskId: prepared.target.taskId, itemId: prepared.item.id, executionId: input.execution_id,
    sourceEventId: prepared.failed.sourceEventId, sourceFileId: prepared.failed.sourceFileId,
    sourceRef: prepared.failed.sourceRef, sha256: prepared.failed.sha256,
    attemptNo: latest.attemptNo + 1, retryOf: latest.id, triggerKind: 'manual',
    status: 'uploading', createdAt: deps.clock(),
  }
  tx.deliveries.addAttempt(attempt)
  if (!tx.deliveries.setItem({
    itemId: prepared.item.id, expectedRevision: currentItem.revision, status: 'transferring', reasonCode: null,
  })) throw new PlatformError('RETRY_NOT_ALLOWED')
  return { kind: 'started' as const, attempt }
}

/**
 * Commit the retry outcome and its idempotency receipt in one transaction.
 * Returns source_unavailable on a non-retryable source error so the caller discards the candidate.
 */
function commitRetryDelivery(
  deps: Pick<RetryDeps, 'transaction' | 'newId' | 'clock'>,
  context: {
    session: LocalSession
    input: OperationInput<typeof retryDeliveryOperation>
    metadata: CommandMetadata
    requestHash: string
    target: RetryTargetRecord
    item: DeliveryItemRecord
    attempt: NewAttempt
    outcome: PublishOutcome
    artifactId: string
  },
) {
  return deps.transaction(tx => {
    const actor = member(tx, context.session)
    const now = deps.clock()
    const current = tx.deliveries.findAttempt(context.input.execution_id, context.attempt.id)
    if (!current || current.status !== 'uploading') throw new PlatformError('RETRY_NOT_ALLOWED')
    const receipt = {
      actor, metadata: context.metadata, requestHash: context.requestHash,
      resourceId: context.target.taskId, now,
    }
    if ('failure' in context.outcome) {
      if (!tx.deliveries.fail(context.attempt, context.outcome.failure, now, ['uploading'])) {
        throw new PlatformError('RETRY_NOT_ALLOWED')
      }
      if (context.outcome.failure.status !== 'transfer_failed') return { kind: 'source_unavailable' as const }
      const output = attemptOutput(context.attempt, 'failed')
      recordRetryReceipt(tx, deps, { ...receipt, output })
      return { kind: 'done' as const, output }
    }
    if (!tx.deliveries.verify(context.attempt, {
      id: context.artifactId, now, sizeBytes: context.outcome.sizeBytes,
      name: context.item.name, mediaType: mediaTypeFor(context.item.name),
    }, planDeliveryVerification(['uploading']))) throw new PlatformError('RETRY_NOT_ALLOWED')
    markDeliveryDelivered(tx, {
      taskId: context.target.taskId, executionId: context.input.execution_id, turnId: context.target.turnId,
      sessionId: context.target.sessionId, item: {
        key: context.item.itemKey, required: context.item.required, status: 'verified',
      },
      artifactId: context.artifactId, now, eventId: deps.newId(),
    })
    const output = attemptOutput(context.attempt, 'verified')
    recordRetryReceipt(tx, deps, { ...receipt, output })
    return { kind: 'done' as const, output }
  })
}

/** Owns the manual retry flow: idempotency, source verification, publication and receipt storage. */
function createRetryDeliveryHandler(deps: RetryDeps) {
  return {
    /**
     * Retry a failed delivery without starting a new execution or model call.
     * The idempotency key is bound to the request hash; transport failures never trigger automatic retries.
     */
    async retryDelivery(
      session: LocalSession, input: OperationInput<typeof retryDeliveryOperation>, metadata: CommandMetadata,
    ): Promise<OperationOutput<typeof retryDeliveryOperation>> {
      const requestHash = deps.hash(JSON.stringify([input.execution_id, input.item_id, input.failed_attempt_id]))
      const prepared = deps.transaction(tx => prepareRetryDelivery(tx, session, input, metadata, requestHash))
      if (prepared.kind === 'replay' || prepared.kind === 'existing') return prepared.data

      const source = sourceFor(input.execution_id, prepared.failed.sha256, prepared.failed.sourceEventId, prepared.failed.sourceRef)
      try {
        deps.files.verify(source)
      } catch {
        throw new PlatformError('SOURCE_UNAVAILABLE')
      }

      const started = deps.transaction(tx => startRetryDelivery(deps, tx, session, input, prepared))
      if (started.kind === 'existing') return started.data
      const attempt = started.attempt

      const outcome = publishSource(deps.files, source)
      const artifactId = deps.newId()
      const finished = commitRetryDelivery(deps, {
        session, input, metadata, requestHash,
        target: prepared.target, item: prepared.item, attempt, outcome, artifactId,
      })
      if (finished.kind === 'source_unavailable') {
        deps.files.discard(source)
        throw new PlatformError('SOURCE_UNAVAILABLE')
      }
      if (!('failure' in outcome)) deps.files.discard(source)
      return finished.output
    },
  }
}

/** Owns authorized artifact downloads and restricted preview access. */
function createArtifactAccess(deps: ArtifactAccessDeps) {
  return {
    /** Check download authorization without reading artifact bytes. */
    authorizeArtifact(session: LocalSession, artifactId: string) {
      deps.transaction(tx => { available(deps, tx, session, artifactId) })
    },

    /** Return the full artifact text for an authorized download. */
    readArtifact(session: LocalSession, artifactId: string): ArtifactContent {
      const file = deps.transaction(tx => available(deps, tx, session, artifactId))
      return { name: file.name, size_bytes: file.sizeBytes, text: readFileOrMarkUnavailable(deps, file, artifactId) }
    },

    /** Probe, truncate and format a bounded preview; unsupported kinds remain download-only. */
    previewArtifact(session: LocalSession, artifactId: string): ArtifactPreview {
      const file = deps.transaction(tx => available(deps, tx, session, artifactId))
      const kind = previewKindFor(file.name, file.mediaType)
      if (!kind) throw new PlatformError('ARTIFACT_PREVIEW_UNSUPPORTED')
      const raw = readFileOrMarkUnavailable(deps, file, artifactId)
      // Probing rejects binary or invalid JSON; oversized previews are truncated with an explicit flag.
      let prepared: ReturnType<typeof preparePreviewText>
      try {
        prepared = preparePreviewText(kind, raw, {
          maxChars: artifactPreviewLimits.maxBytes, maxLines: artifactPreviewLimits.maxLines,
        })
      } catch (error) {
        if (error instanceof PreviewProbeError) throw new PlatformError('ARTIFACT_PREVIEW_UNSUPPORTED')
        throw new PlatformError('INTERNAL_ERROR')
      }
      return {
        name: file.name, size_bytes: file.sizeBytes, kind, text: prepared.text,
        limits: { max_bytes: artifactPreviewLimits.maxBytes, max_lines: artifactPreviewLimits.maxLines },
        ...(prepared.truncated ? { truncated: true } : {}),
      }
    },
  }
}

/** Compose the delivery subservices over the shared platform dependencies. */
export function createResultDelivery(deps: ResultDeliveryDeps) {
  return {
    ...createPendingDeliveryFinisher(deps),
    ...createDeliveryQueries(deps),
    ...createRetryDeliveryHandler(deps),
    ...createArtifactAccess(deps),
  }
}

export type ResultDelivery = ReturnType<typeof createResultDelivery>
