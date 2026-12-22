import type { TaskContextSpecV2 } from '@mofang/contracts/internal'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalSession } from '../identity/local-identity.js'
import type { MessageRecord } from '../tasks/turn-repo.js'
import { PlatformError } from '../kernel/errors.js'
import {
  buildTurnContext, deepFreeze, type BuiltTurnContext, type ContextArtifactRecord, type ContextInputRefRecord,
  type ContextViewMessage, type TurnContextView,
} from './context-builder.js'
import { CONTEXT_LIMITS, parseContextSnapshot } from './context-snapshot.js'
import { filterSensitiveContent } from './sensitive-filter.js'

export interface ContextSnapshotRecord {
  id: string
  executionId: string
  kind: string
  sequence: number
  schemaVersion: number
  contentJson: string
  digest: string
  capturedAt: number
}

export interface ContextExecutionRecord {
  executionId: string
  taskId: string
  sessionId: string
  turnId: string
  turnNo: number
  ownerId: string
  workspaceId: string
}

export interface RuntimeSessionBindingRecord {
  id: string
  executionId: string
  runtime: 'pi' | 'codex'
  nativeSessionId: string
  boundAt: number
  endedAt: number | null
}

export interface RuntimeSessionBindingInput {
  id: string
  executionId: string
  runtime: 'pi' | 'codex'
  nativeSessionId: string
  boundAt: number
}

export interface TurnContextRequest {
  actorId: string
  session: LocalSession
  sessionId: string
  workspaceId: string
  taskId: string
  turnId: string
  turnNo: number
  message: { id: string; role: 'user' | 'assistant'; content: string; sequence: number; createdAt: number }
  inputRefs?: string[]
  artifactRefs?: string[]
  now: number
}

export interface ContextInputObjectRecord {
  id: string
  objectRef: string
  sha256: string
  sizeBytes: number
}

export interface ContextRepo {
  snapshot(executionId: string): ContextSnapshotRecord | undefined
  // Raw fixed policy snapshot content for an execution; old snapshots may omit tool_policy.
  policyContent(executionId: string): string | undefined
  execution(executionId: string): ContextExecutionRecord | undefined
  messages(sessionId: string, ids: string[]): MessageRecord[]
  turnMessages(turnId: string): MessageRecord[]
  inputRefs(ids: string[]): ContextInputRefRecord[]
  inputObjects(ids: string[]): ContextInputObjectRecord[]
  artifacts(taskId: string, ids: string[]): ContextArtifactRecord[]
  bindNativeSession(binding: RuntimeSessionBindingInput): RuntimeSessionBindingRecord
  currentBinding(executionId: string): RuntimeSessionBindingRecord | undefined
  bindings(executionId: string): RuntimeSessionBindingRecord[]
  bindingByNative(runtime: string, nativeSessionId: string): RuntimeSessionBindingRecord | undefined
}

export function assembleTurnContext(
  tx: LocalTransaction, input: TurnContextRequest, hash: (content: string) => string,
): BuiltTurnContext {
  const history = tx.turns.messages(input.sessionId, 0, CONTEXT_LIMITS.historyMessages + 1)
    .filter(message => message.sequence < input.message.sequence)
    .map(message => ({
      id: message.id, turnId: message.turnId, role: message.role, kind: message.kind,
      content: message.content, sequence: message.sequence, createdAt: message.createdAt,
    }))
  const inputRequests = (input.inputRefs ?? []).map(id => ({ id }))
  const inputRecords = inputRequests.length ? tx.context.inputRefs(inputRequests.map(request => request.id)) : []
  const artifactRequests = (input.artifactRefs ?? []).map(id => ({ id }))
  const artifactRecords = artifactRequests.length ? tx.context.artifacts(input.taskId, artifactRequests.map(request => request.id)) : []
  return buildTurnContext({
    actorId: input.actorId,
    instanceId: input.session.instanceId,
    workspaceId: input.workspaceId,
    taskId: input.taskId,
    authVersion: input.session.authVersion,
    securityEpoch: input.session.securityEpoch,
    checkedAt: input.now,
    turnId: input.turnId,
    turnNo: input.turnNo,
    history,
    currentMessage: {
      id: input.message.id, role: input.message.role, content: input.message.content,
      sequence: input.message.sequence, createdAt: input.message.createdAt,
    },
    inputRefs: { requested: inputRequests, records: inputRecords },
    artifactRefs: { requested: artifactRequests, records: artifactRecords },
    authorizationBasis: 'local_session',
  }, hash)
}

/**
 * Records the runtime-native conversation id observed for an execution. Both Pi (in-memory
 * `get_state.sessionId`) and Codex (thread id) use the same table: one live binding per
 * execution, same-native-id conflicts are rejected by storage, and rebinding closes the
 * previous row instead of deleting history. This is provenance only; task/session ids are
 * allocated by the platform and never derived from the native id.
 */
export function bindExecutionSession(
  tx: LocalTransaction,
  input: { executionId: string; runtime: 'pi' | 'codex'; nativeSessionId: string; now: number; newId: () => string },
): RuntimeSessionBindingRecord {
  return tx.context.bindNativeSession({
    id: input.newId(), executionId: input.executionId, runtime: input.runtime,
    nativeSessionId: input.nativeSessionId, boundAt: input.now,
  })
}

function viewMessage(message: MessageRecord): ContextViewMessage {
  return {
    message_id: message.id, turn_id: message.turnId, role: message.role, kind: message.kind,
    sequence: message.sequence, content: filterSensitiveContent(message.content),
  }
}

function ordered(messages: readonly MessageRecord[]): MessageRecord[] {
  return [...messages].sort((left, right) =>
    left.sequence - right.sequence || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
}

// Rebuilds the immutable adapter view from persisted snapshot + messages after restart or replay.
export function loadTurnContextView(
  tx: LocalTransaction, executionId: string, hash: (content: string) => string,
): TurnContextView | undefined {
  const record = tx.context.snapshot(executionId)
  if (!record) return undefined
  const spec = parseContextSnapshot(record, hash)
  const info = tx.context.execution(executionId)
  if (!info) throw new PlatformError('INTERNAL_ERROR')
  // A same-turn retry reuses the turn's snapshot; notices written by a previous failed attempt must
  // not leak into the retried attempt's prompt.
  const currentMessages = ordered(tx.context.turnMessages(info.turnId))
    .filter(message => message.kind !== 'outcome_notice')
  const currentUser = currentMessages.find(message => message.role === 'user') ?? currentMessages[0]
  if (!currentUser) throw new PlatformError('INTERNAL_ERROR')

  if (!('schema_version' in spec)) {
    return deepFreeze<TurnContextView>({
      schema_version: 1,
      turn_id: info.turnId,
      turn_no: info.turnNo,
      snapshot: spec,
      snapshot_digest: record.digest,
      messages: currentMessages.map(viewMessage),
      current_message_id: currentUser.id,
      input_refs: [],
      artifact_refs: [],
      authorization: null,
    })
  }

  const historyIds = spec.history_messages.map(ref => ref.message_id)
  const historyRecords = historyIds.length ? tx.context.messages(info.sessionId, historyIds) : []
  const byId = new Map(historyRecords.map(message => [message.id, message]))
  const messages: ContextViewMessage[] = []
  for (const ref of spec.history_messages) {
    const message = byId.get(ref.message_id)
    if (!message || message.turnId !== ref.turn_id || message.role !== ref.role || message.sequence !== ref.sequence) {
      throw new PlatformError('INTERNAL_ERROR')
    }
    messages.push(viewMessage(message))
  }
  for (const message of currentMessages) messages.push(viewMessage(message))
  return deepFreeze<TurnContextView>({
    schema_version: 2,
    turn_id: info.turnId,
    turn_no: info.turnNo,
    snapshot: spec,
    snapshot_digest: record.digest,
    messages,
    current_message_id: currentUser.id,
    input_refs: spec.input_refs as TaskContextSpecV2['input_refs'],
    artifact_refs: spec.artifact_refs as TaskContextSpecV2['artifact_refs'],
    authorization: spec.authorization,
  })
}
