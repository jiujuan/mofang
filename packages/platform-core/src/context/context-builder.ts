import { taskContextSpecV2Schema, type TaskContextSpec, type TaskContextSpecV2 } from '@mofang/contracts/internal'
import { PlatformError } from '../application/platform-error.js'
import {
  CONTEXT_LIMITS, createContextSnapshot, utf8Bytes, type ContextSnapshot,
} from './context-snapshot.js'
import { containsSensitiveContent, filterSensitiveContent } from './sensitive-filter.js'

export type ContextMessageKind = 'answer' | 'outcome_notice'

export interface ContextHistoryMessage {
  id: string
  turnId: string
  role: 'user' | 'assistant'
  kind?: ContextMessageKind
  content: string
  sequence: number
  createdAt: number
}

export interface ContextCurrentMessage {
  id: string
  role: 'user' | 'assistant'
  kind?: ContextMessageKind
  content: string
  sequence: number
  createdAt: number
}

export interface ContextInputRefRecord {
  id: string
  workspaceId: string
  ownerId: string
  version: number
  name: string
  mediaType: string
  sizeBytes: number
  sha256: string
  createdAt: number
  expiresAt: number
  purgedAt: number | null
}

export interface ContextArtifactRecord {
  id: string
  taskId: string
  turnId: string
  executionId: string
  workspaceId: string
  ownerId: string
  name: string
  sha256: string
  availability: string
  expiresAt: number | null
  purgedAt: number | null
}

export interface ContextInputRequest {
  id: string
  version?: number
  sha256?: string
}

export interface ContextArtifactRequest {
  id: string
  sha256?: string
}

export interface ContextRefSelection<Request, Record> {
  requested: readonly Request[]
  records: readonly Record[]
}

export interface ContextBuildInput {
  actorId: string
  instanceId: string
  workspaceId: string
  taskId: string
  authVersion: number
  securityEpoch: number
  checkedAt: number
  turnId: string
  turnNo: number
  history: readonly ContextHistoryMessage[]
  currentMessage: ContextCurrentMessage
  inputRefs?: ContextRefSelection<ContextInputRequest, ContextInputRefRecord>
  artifactRefs?: ContextRefSelection<ContextArtifactRequest, ContextArtifactRecord>
  authorizationBasis?: TaskContextSpecV2['authorization']['basis']
}

export interface ContextViewMessage {
  readonly message_id: string
  readonly turn_id: string
  readonly role: 'user' | 'assistant'
  // outcome_notice marks a platform-written summary of an unfinished turn so adapters can label it for the model.
  readonly kind: ContextMessageKind
  readonly sequence: number
  readonly content: string
}

// Engine-independent, read-only context consumed by adapters (T10). It never contains credentials.
export interface TurnContextView {
  readonly schema_version: 1 | 2
  readonly turn_id: string
  readonly turn_no: number
  readonly snapshot: Readonly<TaskContextSpec>
  readonly snapshot_digest: string
  readonly messages: readonly ContextViewMessage[]
  readonly current_message_id: string
  readonly input_refs: readonly TaskContextSpecV2['input_refs'][number][]
  readonly artifact_refs: readonly TaskContextSpecV2['artifact_refs'][number][]
  readonly authorization: TaskContextSpecV2['authorization'] | null
}

export interface BuiltTurnContext {
  snapshot: TaskContextSpecV2
  snapshotRecord: ContextSnapshot
  view: TurnContextView
}

export function deepFreeze<Value>(value: Value): Readonly<Value> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
  }
  return value
}

const digestPattern = /^[0-9a-f]{64}$/i

export interface InputRefSelectionInspection {
  refs: TaskContextSpecV2['input_refs']
  errors: { field: string; code: string }[]
}

export function inspectInputRefs(input: {
  actorId: string
  workspaceId: string
  checkedAt: number
  requested: readonly ContextInputRequest[]
  records: readonly ContextInputRefRecord[]
  fieldPrefix?: string
}): InputRefSelectionInspection {
  const refs: TaskContextSpecV2['input_refs'] = []
  const errors: { field: string; code: string }[] = []
  const records = new Map(input.records.map(record => [record.id, record]))
  const seen = new Set<string>()
  const prefix = input.fieldPrefix ?? 'input_refs'
  input.requested.forEach((request, index) => {
    const fail = (code: string) => errors.push({ field: `${prefix}[${index}]`, code })
    if (seen.has(request.id)) return fail('duplicate')
    seen.add(request.id)
    const record = records.get(request.id)
    if (!record) return fail('not_found')
    if (record.ownerId !== input.actorId || record.workspaceId !== input.workspaceId) return fail('forbidden')
    if (record.purgedAt !== null) return fail('purged')
    if (!Number.isFinite(record.expiresAt) || record.expiresAt <= input.checkedAt) return fail('expired')
    const name = record.name.trim()
    const mediaType = record.mediaType.trim()
    if (name.length < 1 || name.length > 255) return fail('invalid_name')
    if (containsSensitiveContent(name)) return fail('sensitive_name')
    if (mediaType.length < 1 || mediaType.length > 127) return fail('invalid_media_type')
    if (containsSensitiveContent(mediaType)) return fail('sensitive_media_type')
    if (!Number.isInteger(record.version) || record.version < 1 || record.version > 1_000_000) {
      return fail('invalid_metadata')
    }
    if (request.version !== undefined && request.version !== record.version) return fail('version_mismatch')
    if (!Number.isInteger(record.sizeBytes) || record.sizeBytes < 0 || record.sizeBytes > 1_000_000_000) {
      return fail('invalid_metadata')
    }
    if (!digestPattern.test(record.sha256)) return fail('invalid_metadata')
    if (request.sha256 !== undefined && request.sha256.toLowerCase() !== record.sha256.toLowerCase()) {
      return fail('sha_mismatch')
    }
    refs.push({
      input_id: record.id, version: record.version, name, media_type: mediaType,
      size_bytes: record.sizeBytes, sha256: record.sha256, expires_at: new Date(record.expiresAt).toISOString(),
    })
  })
  return { refs, errors }
}

function snapshotInputRefs(input: ContextBuildInput): TaskContextSpecV2['input_refs'] {
  const selection = input.inputRefs ?? { requested: [], records: [] }
  if (selection.requested.length > CONTEXT_LIMITS.inputRefs) throw new PlatformError('CONTEXT_LIMIT_EXCEEDED')
  const inspected = inspectInputRefs({
    actorId: input.actorId, workspaceId: input.workspaceId, checkedAt: input.checkedAt,
    requested: selection.requested, records: selection.records,
  })
  if (inspected.errors.length) throw new PlatformError('INPUT_REF_UNAVAILABLE', inspected.errors)
  return inspected.refs
}

function snapshotArtifactRefs(
  input: ContextBuildInput, historyTurnIds: ReadonlySet<string>,
): TaskContextSpecV2['artifact_refs'] {
  const selection = input.artifactRefs ?? { requested: [], records: [] }
  if (selection.requested.length > CONTEXT_LIMITS.artifactRefs) throw new PlatformError('CONTEXT_LIMIT_EXCEEDED')
  const records = new Map(selection.records.map(record => [record.id, record]))
  const seen = new Set<string>()
  return selection.requested.map(request => {
    if (seen.has(request.id)) throw new PlatformError('ARTIFACT_UNAVAILABLE')
    seen.add(request.id)
    const record = records.get(request.id)
    const name = record?.name.trim() ?? ''
    if (!record || record.taskId !== input.taskId || record.ownerId !== input.actorId ||
        record.workspaceId !== input.workspaceId || record.turnId === input.turnId ||
        !historyTurnIds.has(record.turnId) || record.availability !== 'available' || record.purgedAt !== null ||
        (record.expiresAt !== null && (!Number.isFinite(record.expiresAt) || record.expiresAt <= input.checkedAt)) ||
        name.length < 1 || name.length > 255 || containsSensitiveContent(name) ||
        !digestPattern.test(record.sha256) ||
        (request.sha256 !== undefined && request.sha256.toLowerCase() !== record.sha256.toLowerCase())) {
      throw new PlatformError('ARTIFACT_UNAVAILABLE')
    }
    return {
      artifact_id: record.id, turn_id: record.turnId, execution_id: record.executionId,
      name, sha256: record.sha256, availability: 'available',
    }
  })
}

/**
 * Pure context assembly: fixes session history, current message, input/artifact references and
 * authorization basis into a versioned snapshot plus an engine-independent read-only view.
 * Over-limit input is rejected explicitly; it is never truncated.
 */
export function buildTurnContext(input: ContextBuildInput, hash: (content: string) => string): BuiltTurnContext {
  const history = [...input.history].sort((left, right) =>
    left.sequence - right.sequence || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  if (history.length > CONTEXT_LIMITS.historyMessages) throw new PlatformError('CONTEXT_LIMIT_EXCEEDED')
  let previousSequence = 0
  let messageBytes = utf8Bytes(input.currentMessage.content)
  for (const message of history) {
    if (!Number.isInteger(message.sequence) || message.sequence <= previousSequence ||
        message.sequence >= input.currentMessage.sequence ||
        (message.role !== 'user' && message.role !== 'assistant')) {
      throw new PlatformError('INTERNAL_ERROR')
    }
    previousSequence = message.sequence
    messageBytes += utf8Bytes(message.content)
  }
  if (messageBytes > CONTEXT_LIMITS.messageBytes) throw new PlatformError('CONTEXT_LIMIT_EXCEEDED')
  if (input.currentMessage.role !== 'user' && input.currentMessage.role !== 'assistant') {
    throw new PlatformError('INTERNAL_ERROR')
  }
  if (!Number.isFinite(input.checkedAt)) throw new PlatformError('INTERNAL_ERROR')

  const basis = input.authorizationBasis ?? 'local_session'
  if (basis !== 'local_session' && basis !== 'grant' && basis !== 'ownership') {
    throw new PlatformError('INTERNAL_ERROR')
  }
  const historyTurnIds = new Set(history.map(message => message.turnId))
  const snapshot = taskContextSpecV2Schema.parse({
    schema_version: 2,
    actor_id: input.actorId,
    instance_id: input.instanceId,
    workspace_id: input.workspaceId,
    auth_version: input.authVersion,
    security_epoch: input.securityEpoch,
    history_messages: history.map(message => ({
      message_id: message.id, turn_id: message.turnId, role: message.role, sequence: message.sequence,
    })),
    input_refs: snapshotInputRefs(input),
    artifact_refs: snapshotArtifactRefs(input, historyTurnIds),
    authorization: {
      basis,
      actor_id: input.actorId,
      workspace_id: input.workspaceId,
      auth_version: input.authVersion,
      security_epoch: input.securityEpoch,
      checked_at: new Date(input.checkedAt).toISOString(),
    },
  })
  const snapshotRecord = createContextSnapshot(snapshot, hash)
  const messages: ContextViewMessage[] = [
    ...history.map(message => ({
      message_id: message.id, turn_id: message.turnId, role: message.role, kind: message.kind ?? 'answer',
      sequence: message.sequence, content: filterSensitiveContent(message.content),
    })),
    {
      message_id: input.currentMessage.id, turn_id: input.turnId, role: input.currentMessage.role,
      kind: input.currentMessage.kind ?? 'answer', sequence: input.currentMessage.sequence,
      content: filterSensitiveContent(input.currentMessage.content),
    },
  ]
  const view = deepFreeze<TurnContextView>({
    schema_version: 2,
    turn_id: input.turnId,
    turn_no: input.turnNo,
    snapshot,
    snapshot_digest: snapshotRecord.digest,
    messages,
    current_message_id: input.currentMessage.id,
    input_refs: snapshot.input_refs,
    artifact_refs: snapshot.artifact_refs,
    authorization: snapshot.authorization,
  })
  return { snapshot, snapshotRecord, view }
}
