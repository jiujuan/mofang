import {
  uploadInputsOperation,
  type CommandMetadata, type InputRef, type OperationInput, type OperationOutput,
  type UploadInputsResult,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalRole } from '../identity/identity-repo.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import {
  defaultInputRefTtlMs, inputNameKey, issuesToPlatformError, validateUploadBatch,
  type InputUploadLimits, type ValidatedInputFile,
} from '../workspaces/input-ref.js'
import type { InputRefRecord } from '../workspaces/workspaces-repo.js'
import { PlatformError } from './platform-error.js'
import type { WorkspaceDependencies } from './workspaces.js'

export interface InputObjectStore {
  /** Writes a new immutable object. Existing references are never overwritten. */
  put(objectRef: string, bytes: Uint8Array): void
  remove(objectRef: string): void
  /** Reads and verifies the stored bytes against the expected digest and size. */
  read(objectRef: string, sha256: string, sizeBytes: number): Uint8Array
}

export interface InputOperationsDeps extends WorkspaceDependencies {
  objects: InputObjectStore
  hashBytes(bytes: Uint8Array): string
  inputLimits?: InputUploadLimits
  inputTtlMs?: number
}

export function inputRefView(record: InputRefRecord): InputRef {
  return {
    input_id: record.id, workspace_id: record.workspaceId, version: record.version,
    name: record.name, media_type: record.mediaType, size_bytes: record.sizeBytes,
    sha256: record.sha256, expires_at: new Date(record.expiresAt).toISOString(),
  }
}

export function createInputOperations(deps: InputOperationsDeps) {
  const { transaction, clock, newId, hash, objects } = deps

  function forMember<Result>(session: LocalSession, run: (tx: LocalTransaction, actorId: string, role: LocalRole) =>
    Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ): Result {
    return transaction<Result>(tx => {
      const actor = requireLocalActor(tx.identity.account(), session, 'workbench.use')
      return run(tx, actor.actorId, actor.activeRole)
    })
  }

  function ownedSpace(tx: LocalTransaction, actorId: string, workspaceId: string) {
    if (!tx.workspaces.findOwned(actorId, workspaceId)) throw new PlatformError('RESOURCE_NOT_FOUND')
  }

  function removeWritten(objectRefs: readonly string[]) {
    for (const objectRef of objectRefs) {
      try {
        objects.remove(objectRef)
      } catch {
        // Best-effort rollback of staged objects; the database transaction has no reference to them.
      }
    }
  }

  function uploadInputs(
    session: LocalSession,
    raw: OperationInput<typeof uploadInputsOperation>,
    metadata: CommandMetadata,
  ): OperationOutput<typeof uploadInputsOperation> {
    const input = uploadInputsOperation.input.parse(raw)
    const requestHash = hash(JSON.stringify([input.workspace_id, input.files]))
    const preflight = forMember(session, (tx, actorId) => {
      ownedSpace(tx, actorId, input.workspace_id)
      const prior = tx.requests.find(actorId, uploadInputsOperation.name, metadata.idempotency_key)
      if (!prior) return { kind: 'new' as const }
      if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
      return {
        kind: 'replay' as const,
        result: uploadInputsOperation.output.parse(JSON.parse(prior.receiptJson)),
      }
    })
    if (preflight.kind === 'replay') return preflight.result

    const validated = validateUploadBatch({
      files: input.files, hashBytes: deps.hashBytes,
      ...(deps.inputLimits ? { limits: deps.inputLimits } : {}),
    })
    if (validated.issues.length > 0) {
      const failure = issuesToPlatformError(validated.issues)
      throw new PlatformError(failure.code, failure.fieldErrors)
    }

    const now = clock()
    const expiresAt = now + (deps.inputTtlMs ?? defaultInputRefTtlMs)
    const staged = validated.files.map((file: ValidatedInputFile) => ({
      file, id: newId(), objectRef: 'input-' + newId(),
    }))
    const written: string[] = []
    try {
      for (const item of staged) {
        objects.put(item.objectRef, item.file.bytes)
        written.push(item.objectRef)
      }
      const outcome = forMember(session, (tx, actorId, role) => {
        ownedSpace(tx, actorId, input.workspace_id)
        const prior = tx.requests.find(actorId, uploadInputsOperation.name, metadata.idempotency_key)
        if (prior) {
          if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
          return {
            replayed: true,
            result: uploadInputsOperation.output.parse(JSON.parse(prior.receiptJson)),
          }
        }
        const activeKeys = new Set(tx.workspaces.listActiveInputRefs(actorId, input.workspace_id, now)
          .map(record => inputNameKey(record.name)))
        const duplicate = staged.findIndex(item => activeKeys.has(item.file.nameKey))
        if (duplicate >= 0) {
          throw new PlatformError('INPUT_NAME_CONFLICT', [{ field: `files[${duplicate}].name`, code: 'duplicate_name' }])
        }
        const records: InputRefRecord[] = staged.map(item => ({
          id: item.id, workspaceId: input.workspace_id, ownerId: actorId, version: 1,
          name: item.file.name, objectRef: item.objectRef, mediaType: item.file.mediaType,
          sizeBytes: item.file.sizeBytes, sha256: item.file.sha256,
          createdAt: now, expiresAt, purgedAt: null,
        }))
        for (const record of records) tx.workspaces.insertInputRef(record)
        const result: UploadInputsResult = { input_refs: records.map(inputRefView) }
        tx.requests.add({
          id: newId(), actorId, role, operation: uploadInputsOperation.name,
          idempotencyKey: metadata.idempotency_key, requestHash, resourceId: input.workspace_id,
          acceptedAt: now, receiptJson: JSON.stringify(result),
        })
        return { replayed: false, result }
      })
      if (outcome.replayed) removeWritten(written)
      return outcome.result
    } catch (error) {
      removeWritten(written)
      throw error
    }
  }

  function cleanupInputs(): { purged: string[] } {
    const now = clock()
    const expired = transaction(tx => {
      const records = tx.workspaces.listExpiredUnreferencedInputs(now, 200)
      for (const record of records) tx.workspaces.markInputPurged(record.id, now)
      return records
    })
    for (const record of expired) objects.remove(record.objectRef)
    return { purged: expired.map(record => record.id) }
  }

  return { uploadInputs, cleanupInputs }
}

export type InputOperations = ReturnType<typeof createInputOperations>
