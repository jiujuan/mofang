// Delivery repository contracts: per-turn manifests, attempts, artifacts and provenance reads.
import type { ArtifactProvenance, DeliveryList } from '@mofang/contracts/public'
import type { TaskRecord } from '../tasks/task-repo.js'
import type { NewEventRecord } from '../events/event-repo.js'

export type DeliveryStatus = DeliveryList['items'][number]['status']

export interface TaskDeliveryItemRow {
  itemKey: string
  required: boolean
  status: string
}

export interface DeliveryCompletionSource {
  revision: number
  lastSequence: number
  turnNo: number
  attemptNo: number
  latestTurnNo: number
  latestAttemptNo: number
}

export interface ResultSource {
  executionId: string
  sha256: string
  sourceEventId: string
}

export interface ResultSourceCandidate {
  readonly executionId: string
  readonly eventId: string
  readonly sequence: number
  readonly eventType: string
  readonly eventOutcome: string | null
  readonly linkedSourceEventId: string | null
  readonly evidence: string | null
  readonly receiptOutcome: string | null
  readonly sha256: string | null
}

export interface DeliveryItemRecord {
  id: string
  taskId: string
  executionId: string
  itemKey: string
  name: string
  required: boolean
  status: DeliveryStatus
  reasonCode: string | null
  ruleJson: string
  revision: number
}

export interface DeliverySummarySourceRow {
  readonly itemId: string
  readonly key: string
  readonly required: boolean
  readonly rawStatus: DeliveryStatus
  readonly rawReasonCode: string | null
  readonly executionState: string
  readonly executionFailurePhase: string | null
  readonly executionErrorCode: string | null
  readonly lastAttemptId: string | null
  readonly artifacts: DeliveryList['items'][number]['artifacts']
}

export interface DeliveryAttemptRecord {
  id: string
  taskId: string
  itemId: string
  executionId: string
  sourceEventId: string
  sourceFileId: string
  sourceRef: string
  sha256: string
  attemptNo: number
  retryOf: string | null
  triggerKind: 'initial' | 'automatic' | 'manual'
  status: 'queued' | 'uploading' | 'failed' | 'verified'
  errorCode: string | null
  createdAt: number
  finishedAt: number | null
}

export interface NewAttempt {
  id: string
  taskId: string
  itemId: string
  executionId: string
  sourceEventId: string
  sourceFileId: string
  sourceRef: string
  sha256: string
  attemptNo: number
  retryOf: string | null
  triggerKind: 'initial' | 'automatic' | 'manual'
  status: 'queued' | 'uploading' | 'failed' | 'verified'
  createdAt: number
}

export interface RegisteredArtifact {
  id: string
  sizeBytes: number
  name: string
  mediaType: string
  now: number
}

export interface RegisteredResult extends ResultSource {
  id: string
  workspaceId: string
  sizeBytes: number
  objectRef: string
  name: string
  mediaType: string
  availability: string
  expiresAt: number | null
}

export type ResultFailure = {
  status: 'missing' | 'invalid' | 'transfer_failed'
  reason: string
}

export interface DeliveryTurnRecord {
  turnId: string
  turnNo: number
  taskId: string
  taskOwnerId: string
  agentVersionId: string
  executionId: string
  attemptNo: number
  taskResult: DeliveryList['task_result']
  runtimeOutcome: DeliveryList['runtime_outcome']
  executionState: DeliveryList['execution_state']
  failurePhase: DeliveryList['failure_phase']
}

export interface RetryTargetRecord {
  taskId: string
  ownerId: string
  workspaceId: string
  sessionId: string
  turnId: string
  taskResult: DeliveryList['task_result']
  executionId: string
  executionState: DeliveryList['execution_state']
  failurePhase: DeliveryList['failure_phase']
}

export interface DeliveryCompletionPlan {
  taskId: string
  executionId: string
  turnId: string
  sessionId: string
  now: number
  expected: { taskRevision: number; sessionSequence: number }
  task: { revision: number; updatedAt: number; result?: 'delivered' }
  turnPatch?: { status: 'delivered' }
  session: { lastSequence: number }
  event: NewEventRecord
}

export interface DeliveryVerificationOptions {
  readonly expectedStatuses: readonly DeliveryAttemptRecord['status'][]
  readonly validation: { readonly utf8: boolean; readonly digest_verified: boolean; readonly size_verified: boolean }
}

export interface DeliveriesRepo {
  itemsForExecution(executionId: string): DeliverySummarySourceRow[]
  latestItems(taskId: string): TaskDeliveryItemRow[]
  completionSource(input: { taskId: string; executionId: string; turnId: string; sessionId: string }): DeliveryCompletionSource | undefined
  completeDelivery(plan: DeliveryCompletionPlan): void
  deliveryTurns(taskId: string): DeliveryTurnRecord[]
  manifest(executionId: string): DeliveryItemRecord[]
  sourceCandidates(row: TaskRecord): ResultSourceCandidate[]
  item(executionId: string, itemId: string): DeliveryItemRecord | undefined
  attempt(executionId: string, itemId: string): DeliveryAttemptRecord | undefined
  activeAttempt(executionId: string, itemId: string): DeliveryAttemptRecord | undefined
  findAttempt(executionId: string, attemptId: string): DeliveryAttemptRecord | undefined
  addAttempt(attempt: NewAttempt): void
  setItem(input: { itemId: string; expectedRevision: number; status: DeliveryStatus; reasonCode: string | null }): boolean
  verify(
    attempt: Pick<NewAttempt, 'id' | 'taskId' | 'itemId' | 'executionId' | 'sourceFileId' | 'sourceEventId' | 'sha256'>,
    artifact: RegisteredArtifact,
    options: DeliveryVerificationOptions,
  ): boolean
  fail(
    attempt: Pick<NewAttempt, 'id' | 'itemId'>, failure: ResultFailure, now: number,
    expectedStatuses?: readonly DeliveryAttemptRecord['status'][],
  ): boolean
  failItem(input: { itemId: string; expectedRevision: number; failure: ResultFailure }): boolean
  findOwned(actorId: string, artifactId: string): RegisteredResult | undefined
  provenance(actorId: string, artifactId: string): ArtifactProvenance | undefined
  markUnavailable(artifactId: string): void
  executionContext(actorId: string, executionId: string): RetryTargetRecord | undefined
}
