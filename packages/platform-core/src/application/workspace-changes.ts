// Workspace change-set use cases: seal each settled turn, preview/conflict decisions, durable confirmed
// write-back, recovery evidence and request replay. All I/O runs in trusted host adapters outside DB writes.
import {
  closeWorkspaceChangesRecoveryOperation, previewWorkspaceChangesOperation, resolveWorkspaceChangesOperation,
  workspaceChangeConflictSchema, workspaceChangePreviewSchema, workspaceChangesOperation,
  workspaceChangeSummarySchema, workspaceChangesSchema,
  type CommandMetadata, type OperationInput, type OperationOutput, type WorkspaceChanges,
} from '@mofang/contracts/public'
import { operationCapabilities } from '../identity/capabilities.js'
import { PlatformError } from '../kernel/errors.js'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalSession } from '../identity/local-identity.js'
import type {
  LifecycleEventType, WorkspaceApplyOperationRecord, WorkspaceApplyStepRecord, WorkspaceChangeFiles,
  WorkspaceChangePlanItem, WorkspaceChangesetRecord,
} from '../dependencies.js'
import { createDirectoryBindings, type DirectoryBindingDeps } from './directory-binding.js'
import { createMemberAccess } from './member-access.js'
import { acceptCommand } from './accept-command.js'
import { directoryScopeId } from '../execution/lease.js'

export interface WorkspaceChangeDeps extends DirectoryBindingDeps {
  workspaceChangeFiles?: WorkspaceChangeFiles
  writerId?: () => string
}

const pendingStatuses = new Set<WorkspaceChangesetRecord['status']>(['pending', 'conflicted'])
const activeStatuses = new Set<WorkspaceChangesetRecord['status']>(['applying', 'recovery_required'])

function parseSummary(json: string) {
  return workspaceChangeSummarySchema.parse(JSON.parse(json))
}

function parseConflicts(json: string | null) {
  if (!json) return []
  return JSON.parse(json) as { path: string; kind: 'modified' | 'deleted' | 'type_changed' | 'case_collision' }[]
}

function view(record: WorkspaceChangesetRecord, operationId?: string): WorkspaceChanges {
  const allowed = pendingStatuses.has(record.status) ? ['apply', 'discard'] as const : [] as const
  return workspaceChangesSchema.parse({
    changeset_id: record.id, execution_id: record.executionId, task_id: record.taskId, turn_id: record.turnId,
    status: record.status, revision: record.revision, summary: parseSummary(record.summaryJson),
    conflicts: parseConflicts(record.conflictsJson).map(item => workspaceChangeConflictSchema.parse(item)),
    ...(operationId ? { operation_id: operationId } : {}),
    can_apply: allowed.length > 0, allowed_actions: [...allowed],
  })
}

function appendEvent(tx: LocalTransaction, executionId: string, type: LifecycleEventType,
  payload: Record<string, unknown>, newId: () => string, clock: () => number) {
  const row = tx.tasks.execution(executionId)
  if (!row) return
  const now = clock()
  const id = newId()
  tx.events.appendLifecycle(row, {
    id, type, payloadJson: JSON.stringify(payload), sourceKey: `${type}:${executionId}:${id}`,
    occurredAt: now, now,
  })
}

function earliestPending(records: readonly WorkspaceChangesetRecord[]) {
  return records.find(record => pendingStatuses.has(record.status))
}

function supersedeDependents(tx: LocalTransaction, taskId: string, rootId: string, now: number, reason: string) {
  const all = tx.workspaceChanges.listByTask(taskId)
  const affected = new Set<string>()
  let frontier = [rootId]
  while (frontier.length > 0) {
    const next: string[] = []
    for (const record of all) {
      if (!record.predecessorId || !frontier.includes(record.predecessorId) || affected.has(record.id)) continue
      affected.add(record.id)
      if (pendingStatuses.has(record.status)) {
        tx.workspaceChanges.update(record.id, record.revision, { status: 'superseded', reasonCode: reason, updatedAt: now })
      }
      next.push(record.id)
    }
    frontier = next
  }
}

function stepsFromPlan(operationId: string, items: readonly WorkspaceChangePlanItem[]): WorkspaceApplyStepRecord[] {
  return items.map((item, index) => ({
    operationId, stepNo: index + 1, path: item.path, action: item.action,
    expectedBefore: item.expectedBefore, expectedAfter: item.expectedAfter,
    targetPath: item.targetPath, actualDigest: null, status: 'ready', errorCode: null,
  }))
}

interface TargetContext {
  changeset: WorkspaceChangesetRecord
  taskId: string
  workspaceId: string
  sourcePath: string
  directoryIdentity: string
}

export function createWorkspaceChangeSealing(deps: WorkspaceChangeDeps) {
  const { transaction, clock, newId } = deps
  const bindings = createDirectoryBindings(deps)

  // Called after a normal turn's immutable manifest is sealed. Directory-conflict probing is best effort:
  // a missing or untrusted target keeps the changeset queryable but cannot be confirmed for write-back.
  async function recordSealed(input: {
    executionId: string
    manifestRef: string
    manifestDigest: string
    summary: { added: number; modified: number; deleted: number; total: number }
  }) {
    if (input.summary.total === 0) return undefined
    const context = transaction(tx => {
      const row = tx.tasks.execution(input.executionId)
      if (!row) return undefined
      const pinned = tx.taskWorkspaces.find(row.task.id)
      if (!pinned) return undefined
      const pointer = tx.directories.findPointer(row.task.ownerId, row.task.workspaceId, bindings.currentDevice())
      if (!pointer || pointer.currentDirectoryVersionId !== pinned.directoryVersionId) return undefined
      const version = tx.directories.findVersion(row.task.ownerId, pointer.currentDirectoryVersionId)
      const authorization = tx.directories.findAuthorization(pointer.currentDirectoryVersionId)
      if (!version || !authorization || authorization.trustRevision !== pinned.trustRevision) return undefined
      return { row, version, pinned }
    })
    if (!context) return undefined
    const { row, version, pinned } = context
    const id = newId()
    const now = clock()
    const record: WorkspaceChangesetRecord = {
      id, executionId: input.executionId, taskId: row.task.id, turnId: row.execution.turnId,
      predecessorId: transaction(tx => tx.workspaceChanges.listByTask(row.task.id).at(-1)?.id ?? null),
      manifestRef: input.manifestRef, manifestDigest: input.manifestDigest, baselineRef: pinned.baseRef,
      directoryVersionId: version.id, trustRevision: pinned.trustRevision,
      status: 'pending', summaryJson: JSON.stringify(parseSummary(JSON.stringify(input.summary))),
      conflictsJson: null, reasonCode: null, revision: 1, appliedAt: null, createdAt: now, updatedAt: now,
    }
    transaction(tx => {
      tx.workspaceChanges.add(record)
      appendEvent(tx, input.executionId, 'execution.changes_ready', {
        changeset_id: id, revision: 1, summary: input.summary,
      }, newId, clock)
    })

    const files = deps.workspaceChangeFiles
    if (!files) return record
    try {
      const manifest = await files.readManifest(input.manifestRef, input.manifestDigest)
      const preview = await files.preview({
        changesetId: id, revision: 1, manifestRef: input.manifestRef, manifest,
        targetRoot: version.canonicalPath, directoryIdentity: version.directoryIdentity,
        conflicts: [],
      })
      if (preview.conflicts.length > 0) {
        transaction(tx => {
          const current = tx.workspaceChanges.find(id)
          if (!current || !pendingStatuses.has(current.status)) return
          tx.workspaceChanges.update(id, current.revision, {
            status: 'conflicted', conflictsJson: JSON.stringify(preview.conflicts), updatedAt: clock(),
          })
          appendEvent(tx, input.executionId, 'execution.conflict_detected', {
            changeset_id: id, revision: current.revision + 1, conflict_count: preview.conflicts.length,
          }, newId, clock)
        })
      }
    } catch {
      // Preview is recomputed on demand; sealing itself must not fail because a directory is temporarily offline.
    }
    return record
  }

  return { recordSealed }
}

export type WorkspaceChangeSealing = ReturnType<typeof createWorkspaceChangeSealing>

export function createWorkspaceChangeOperations(deps: WorkspaceChangeDeps) {
  const { transaction, clock, newId, hash } = deps
  const files = deps.workspaceChangeFiles
  const writerId = deps.writerId ?? (() => 'local-writer')
  const bindings = createDirectoryBindings(deps)
  const { forMember, ownedTask } = createMemberAccess({ transaction },
    operationCapabilities['executions.workspaceChanges'])

  function requireFiles() {
    if (!files) throw new PlatformError('CAPABILITY_REQUIRED')
    return files
  }

  function contextFor(tx: LocalTransaction, actorId: string, changeset: WorkspaceChangesetRecord): TargetContext {
    const task = ownedTask(tx, actorId, changeset.taskId)
    if (!changeset.directoryVersionId || !changeset.manifestRef) throw new PlatformError('WORKSPACE_CONFLICT')
    const pointer = tx.directories.findPointer(actorId, task.task.workspaceId, bindings.currentDevice())
    if (!pointer || pointer.currentDirectoryVersionId !== changeset.directoryVersionId) {
      throw new PlatformError('DIRECTORY_UNAVAILABLE')
    }
    bindings.requirePinnedTaskBinding(tx, actorId, changeset.taskId, task.task.workspaceId, clock())
    const version = tx.directories.findVersion(actorId, pointer.currentDirectoryVersionId)
    const authorization = tx.directories.findAuthorization(pointer.currentDirectoryVersionId)
    if (!version || !authorization || authorization.trustRevision !== changeset.trustRevision) {
      throw new PlatformError(changeset.trustRevision !== authorization?.trustRevision ? 'DIRECTORY_UNAVAILABLE' : 'DIRECTORY_UNTRUSTED')
    }
    return {
      changeset, taskId: task.task.id, workspaceId: task.task.workspaceId,
      sourcePath: version.canonicalPath, directoryIdentity: version.directoryIdentity,
    }
  }

  function currentOperation(tx: LocalTransaction, changesetId: string) {
    return tx.workspaceApply.findActive(changesetId)
  }

  function viewFor(tx: LocalTransaction, actorId: string, changeset: WorkspaceChangesetRecord,
    operation?: WorkspaceApplyOperationRecord) {
    const all = tx.workspaceChanges.listByTask(changeset.taskId)
    const result = view(changeset, operation?.id)
    // Only the earliest pending set can be applied, even if an older conflicted record remains visible.
    if (!earliestPending(all) || earliestPending(all)!.id !== changeset.id || currentOperation(tx, changeset.id)) {
      result.can_apply = false
      result.allowed_actions = pendingStatuses.has(changeset.status) ? ['discard'] : []
    }
    void actorId
    return result
  }

  async function preparePreview(actorId: string, changesetId: string, expectedRevision: number,
    conflicts: readonly { path: string; choice: 'overwrite' | 'keep_both' | 'skip' }[] = []) {
    const store = requireFiles()
    const context = transaction(tx => {
      const changeset = tx.workspaceChanges.find(changesetId)
      if (!changeset) throw new PlatformError('RESOURCE_NOT_FOUND')
      if (!pendingStatuses.has(changeset.status)) {
        throw new PlatformError(activeStatuses.has(changeset.status)
          ? 'WORKSPACE_RECOVERY_REQUIRED' : 'WORKSPACE_CONFLICT')
      }
      if (changeset.revision !== expectedRevision) throw new PlatformError('REVISION_CONFLICT')
      return contextFor(tx, actorId, changeset)
    })
    const manifest = await store.readManifest(context.changeset.manifestRef!, context.changeset.manifestDigest!)
    const preview = await store.preview({
      changesetId, revision: expectedRevision, manifestRef: context.changeset.manifestRef!, manifest,
      targetRoot: context.sourcePath, directoryIdentity: context.directoryIdentity, conflicts,
    })
    return { context, preview }
  }

  async function applyOperation(operationId: string) {
    const operation = transaction(tx => tx.workspaceApply.find(operationId))
    if (!operation || operation.status !== 'applying') return
    const store = requireFiles()
    try {
      const steps = transaction(tx => tx.workspaceApply.listSteps(operationId))
      for (const step of steps) {
        const stillActive = transaction(tx => {
          const current = tx.workspaceApply.find(operationId)
          const changeset = current && tx.workspaceChanges.find(current.changesetId)
          if (!current || current.status !== 'applying' || !changeset || changeset.status !== 'applying') return false
          tx.workspaceApply.updateStep(operationId, step.stepNo, { status: 'writing' })
          return true
        })
        if (!stillActive) return
        const result = await store.applyStep({
          planRef: operation.planRef, stepNo: step.stepNo,
          assertGeneration: () => {
            const current = transaction(tx => tx.workspaceApply.find(operationId))
            if (!current || current.status !== 'applying') throw new PlatformError('WORKSPACE_RECOVERY_REQUIRED')
          },
        })
        transaction(tx => {
          tx.workspaceApply.updateStep(operationId, step.stepNo, {
            status: result.status, actualDigest: result.actualDigest,
            ...(result.errorCode ? { errorCode: result.errorCode } : {}),
          })
        })
      }
      transaction(tx => {
        const current = tx.workspaceApply.find(operationId)
        if (!current || current.status !== 'applying') return
        const changeset = tx.workspaceChanges.find(current.changesetId)
        if (!changeset) return
        const now = clock()
        tx.workspaceApply.updateOperation(operationId, { status: 'completed', writerReleasedAt: now, updatedAt: now })
        tx.leases.releaseDirectoryHold(current.leaseId, now)
        tx.workspaceChanges.update(changeset.id, changeset.revision, { status: 'applied', appliedAt: now, updatedAt: now })
        appendEvent(tx, changeset.executionId, 'execution.changes_applied', {
          changeset_id: changeset.id, revision: changeset.revision + 1,
        }, newId, clock)
      })
    } catch {
      transaction(tx => {
        const current = tx.workspaceApply.find(operationId)
        if (!current || current.status !== 'applying') return
        const changeset = tx.workspaceChanges.find(current.changesetId)
        if (!changeset) return
        const now = clock()
        tx.workspaceApply.updateOperation(operationId, { status: 'recovery_required', errorCode: 'write_interrupted', updatedAt: now })
        tx.workspaceChanges.update(changeset.id, changeset.revision, {
          status: 'recovery_required', reasonCode: 'write_interrupted', updatedAt: now,
        })
        appendEvent(tx, changeset.executionId, 'execution.changes_recovery_required', {
          changeset_id: changeset.id, operation_id: operationId, revision: changeset.revision + 1,
        }, newId, clock)
      })
    }
  }

  return {
    workspaceChanges(session: LocalSession, input: OperationInput<typeof workspaceChangesOperation>):
      OperationOutput<typeof workspaceChangesOperation> {
      const parsed = workspaceChangesOperation.input.parse(input)
      return forMember(session, (tx, actorId) => {
        const changeset = tx.workspaceChanges.findByExecution(parsed.execution_id)
        if (!changeset) return { execution_id: parsed.execution_id, changeset: null }
        ownedTask(tx, actorId, changeset.taskId)
        const operation = currentOperation(tx, changeset.id)
        return { execution_id: parsed.execution_id, changeset: viewFor(tx, actorId, changeset, operation) }
      })
    },

    async previewWorkspaceChanges(session: LocalSession, input: OperationInput<typeof previewWorkspaceChangesOperation>):
      Promise<OperationOutput<typeof previewWorkspaceChangesOperation>> {
      const parsed = previewWorkspaceChangesOperation.input.parse(input)
      const actorId = forMember(session, (tx, actor) => {
        const changeset = tx.workspaceChanges.find(parsed.changeset_id)
        if (!changeset) throw new PlatformError('RESOURCE_NOT_FOUND')
        ownedTask(tx, actor, changeset.taskId)
        return actor
      })
      const prepared = await preparePreview(actorId, parsed.changeset_id, parsed.expected_revision, parsed.conflicts ?? [])
      return workspaceChangePreviewSchema.parse({
        changeset_id: parsed.changeset_id, execution_id: prepared.context.changeset.executionId,
        revision: parsed.expected_revision, preview_digest: prepared.preview.previewDigest,
        items: prepared.preview.items, conflicts: prepared.preview.conflicts,
      })
    },

    async resolveWorkspaceChanges(session: LocalSession, input: OperationInput<typeof resolveWorkspaceChangesOperation>,
      metadata: CommandMetadata): Promise<OperationOutput<typeof resolveWorkspaceChangesOperation>> {
      const parsed = resolveWorkspaceChangesOperation.input.parse(input)
      const conflicts = [...(parsed.conflicts ?? [])].sort((a, b) => a.path.localeCompare(b.path))
      const requestHash = hash(JSON.stringify([
        parsed.changeset_id, parsed.expected_revision, parsed.resolution,
        parsed.preview_digest ?? null, conflicts,
      ]))
      // A resend of the same intent is answered from the stored receipt before any target re-check.
      const replayed = forMember(session, (tx, actor) => {
        const prior = tx.requests.find(actor, resolveWorkspaceChangesOperation.name, metadata.idempotency_key)
        if (!prior) return undefined
        if (prior.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
        const changeset = tx.workspaceChanges.find(prior.resourceId)
        if (!changeset) throw new PlatformError('RESOURCE_NOT_FOUND')
        ownedTask(tx, actor, changeset.taskId)
        return viewFor(tx, actor, changeset, currentOperation(tx, changeset.id))
      })
      if (replayed) return replayed
      const actorId = forMember(session, (tx, actor) => {
        const changeset = tx.workspaceChanges.find(parsed.changeset_id)
        if (!changeset) throw new PlatformError('RESOURCE_NOT_FOUND')
        ownedTask(tx, actor, changeset.taskId)
        return actor
      })
      let prepared: Awaited<ReturnType<typeof preparePreview>> | undefined
      let planRef: string | undefined
      let operationId: string | undefined
      if (parsed.resolution === 'apply') {
        if (!parsed.preview_digest) throw new PlatformError('MALFORMED_REQUEST', [
          { field: 'preview_digest', code: 'required' },
        ])
        prepared = await preparePreview(actorId, parsed.changeset_id, parsed.expected_revision, conflicts)
        if (prepared.preview.conflicts.length > 0 || prepared.preview.previewDigest !== parsed.preview_digest) {
          throw new PlatformError('WORKSPACE_CONFLICT')
        }
        operationId = newId()
        planRef = await requireFiles().writePlan(parsed.changeset_id, operationId, {
          changesetId: parsed.changeset_id, operationId, previewDigest: parsed.preview_digest,
          targetRoot: prepared.context.sourcePath,
          targetRootResolved: prepared.preview.targetRootResolved,
          directoryIdentity: prepared.context.directoryIdentity,
          items: prepared.preview.plan,
        })
      }

      let acceptedNow = false
      const result = forMember(session, (tx, actor, role) => acceptCommand(tx.requests, {
        actorId: actor, role, operation: resolveWorkspaceChangesOperation.name,
        idempotencyKey: metadata.idempotency_key,
        requestHash,
      }, clock, newId, () => {
        const changeset = tx.workspaceChanges.find(parsed.changeset_id)
        if (!changeset) throw new PlatformError('RESOURCE_NOT_FOUND')
        const operation = currentOperation(tx, changeset.id)
        return viewFor(tx, actor, changeset, operation)
      }, now => {
        acceptedNow = true
        const changeset = tx.workspaceChanges.find(parsed.changeset_id)
        if (!changeset || !pendingStatuses.has(changeset.status)) throw new PlatformError('WORKSPACE_CONFLICT')
        if (changeset.revision !== parsed.expected_revision) throw new PlatformError('REVISION_CONFLICT')
        const all = tx.workspaceChanges.listByTask(changeset.taskId)
        if (earliestPending(all)?.id !== changeset.id) throw new PlatformError('WORKSPACE_CONFLICT')
        const context = contextFor(tx, actor, changeset)
        if (parsed.resolution === 'discard') {
          const updated = tx.workspaceChanges.update(changeset.id, changeset.revision, {
            status: 'discarded', reasonCode: 'discarded', updatedAt: now,
          })
          if (!updated) throw new PlatformError('REVISION_CONFLICT')
          supersedeDependents(tx, changeset.taskId, changeset.id, now, 'predecessor_discarded')
          // A discarded and rebuilt task must seed its next copy from the real target directory.
          tx.taskWorkspaces.update(changeset.taskId, { status: 'cleaned', updatedAt: now })
          return { resourceId: changeset.id, result: viewFor(tx, actor, updated) }
        }
        if (!operationId || !planRef || !prepared) throw new PlatformError('MALFORMED_REQUEST')
        const lease = tx.leases.acquireDirectoryHold({
          id: `apply-lease:${operationId}`, executionId: changeset.executionId,
          workerId: `workspace-apply:${writerId()}`, scopeId: directoryScopeId(bindings.currentDevice(), context.directoryIdentity),
          now, expiresAt: now + 60_000,
        })
        if (!lease) throw new PlatformError('DIRECTORY_BUSY')
        const operation: WorkspaceApplyOperationRecord = {
          id: operationId, changesetId: changeset.id, leaseId: lease.id,
          confirmedRevision: parsed.expected_revision, previewDigest: parsed.preview_digest!,
          planRef, status: 'applying', writerId: writerId(), writerReleasedAt: null,
          errorCode: null, createdAt: now, updatedAt: now,
        }
        tx.workspaceApply.add(operation, stepsFromPlan(operationId, prepared.preview.plan))
        const updated = tx.workspaceChanges.update(changeset.id, changeset.revision, {
          status: 'applying', updatedAt: now,
        })
        if (!updated) throw new PlatformError('REVISION_CONFLICT')
        return { resourceId: changeset.id, result: viewFor(tx, actor, updated, operation) }
      }))
      if (acceptedNow && parsed.resolution === 'apply' && operationId) void applyOperation(operationId)
      return result
    },

    async closeWorkspaceChangesRecovery(session: LocalSession,
      input: OperationInput<typeof closeWorkspaceChangesRecoveryOperation>, metadata: CommandMetadata):
      Promise<OperationOutput<typeof closeWorkspaceChangesRecoveryOperation>> {
      const parsed = closeWorkspaceChangesRecoveryOperation.input.parse(input)
      const evidence = forMember(session, (tx, actorId) => {
        const changeset = tx.workspaceChanges.find(parsed.changeset_id)
        if (!changeset) throw new PlatformError('RESOURCE_NOT_FOUND')
        ownedTask(tx, actorId, changeset.taskId)
        const operation = tx.workspaceApply.find(parsed.operation_id)
        if (!operation || operation.changesetId !== changeset.id || operation.status !== 'recovery_required') {
          throw new PlatformError('WORKSPACE_RECOVERY_REQUIRED')
        }
        if (changeset.status !== 'recovery_required' || changeset.revision !== parsed.expected_revision) {
          throw new PlatformError('REVISION_CONFLICT')
        }
        return { changeset, operation }
      })
      const store = requireFiles()
      const steps = transaction(tx => tx.workspaceApply.listSteps(parsed.operation_id))
      const observed = await Promise.all(steps.map(async step => {
        if (step.status === 'applied' || step.status === 'skipped') return { step, status: step.status, digest: step.actualDigest }
        const result = await store.inspectStep({ planRef: evidence.operation.planRef, stepNo: step.stepNo })
        return { step, status: result.status, digest: result.actualDigest }
      }))

      return forMember(session, (tx, actor, role) => acceptCommand(tx.requests, {
        actorId: actor, role, operation: closeWorkspaceChangesRecoveryOperation.name,
        idempotencyKey: metadata.idempotency_key,
        requestHash: hash(JSON.stringify([
          parsed.changeset_id, parsed.operation_id, parsed.expected_revision,
          observed.map(item => [item.step.stepNo, item.status, item.digest]),
        ])),
      }, clock, newId, () => {
        const changeset = tx.workspaceChanges.find(parsed.changeset_id)
        if (!changeset) throw new PlatformError('RESOURCE_NOT_FOUND')
        return viewFor(tx, actor, changeset, tx.workspaceApply.find(parsed.operation_id))
      }, now => {
        const changeset = tx.workspaceChanges.find(parsed.changeset_id)
        const operation = tx.workspaceApply.find(parsed.operation_id)
        if (!changeset || !operation || operation.status !== 'recovery_required') {
          throw new PlatformError('WORKSPACE_RECOVERY_REQUIRED')
        }
        if (changeset.revision !== parsed.expected_revision) throw new PlatformError('REVISION_CONFLICT')
        const lease = tx.leases.find(operation.leaseId)
        if (lease && lease.expiresAt > now && operation.writerReleasedAt === null) {
          // The former writer is still inside its lease; recovery cannot take over yet.
          throw new PlatformError('WORKSPACE_RECOVERY_REQUIRED')
        }
        tx.leases.releaseDirectoryHold(operation.leaseId, now)
        for (const item of observed) {
          tx.workspaceApply.updateStep(parsed.operation_id, item.step.stepNo, {
            status: item.status, actualDigest: item.digest,
            ...(item.status === 'unknown' ? { errorCode: 'unverified' } : {}),
          })
        }
        const complete = observed.every(item => item.status === 'applied' || item.status === 'skipped')
        tx.workspaceApply.updateOperation(parsed.operation_id, {
          status: 'closed', writerReleasedAt: now,
          errorCode: complete ? null : 'recovery_unverified', updatedAt: now,
        })
        const status = complete ? 'applied' : 'failed'
        const updated = tx.workspaceChanges.update(changeset.id, changeset.revision, {
          status, appliedAt: complete ? now : null,
          reasonCode: complete ? null : 'recovery_unverified', updatedAt: now,
        })
        if (!updated) throw new PlatformError('REVISION_CONFLICT')
        if (!complete) supersedeDependents(tx, changeset.taskId, changeset.id, now, 'predecessor_failed')
        if (complete) appendEvent(tx, changeset.executionId, 'execution.changes_applied', {
          changeset_id: changeset.id, revision: changeset.revision + 1,
        }, newId, clock)
        return { resourceId: changeset.id, result: viewFor(tx, actor, updated, { ...operation, status: 'closed' }) }
      }))
    },

    // Used by tasks.continue to require an explicit decision when an earlier turn still has pending changes.
    assertContinuation(tx: LocalTransaction, taskId: string,
      pair?: { pending_changeset_id: string; pending_changeset_revision: number }) {
      const pending = earliestPending(tx.workspaceChanges.listByTask(taskId))
      if (!pending) {
        if (pair) throw new PlatformError('WORKSPACE_CONFLICT')
        return
      }
      if (!pair || pair.pending_changeset_id !== pending.id ||
          pair.pending_changeset_revision !== pending.revision) {
        throw new PlatformError('WORKSPACE_CONFLICT')
      }
    },

    lookupChangeset(session: LocalSession, input: {
      operation: string
      idempotency_key: string
      changeset_id: string
    }) {
      return forMember(session, (tx, actorId) => {
        const operation = tx.requests.find(actorId, input.operation, input.idempotency_key)
        if (!operation) return undefined
        const changeset = tx.workspaceChanges.find(input.changeset_id)
        if (!changeset || changeset.taskId !== operation.resourceId) return undefined
        ownedTask(tx, actorId, changeset.taskId)
        return {
          operation: input.operation as typeof resolveWorkspaceChangesOperation.name | typeof closeWorkspaceChangesRecoveryOperation.name,
          changeset_id: changeset.id, task_id: changeset.taskId, status: changeset.status,
          ...(currentOperation(tx, changeset.id) ? { operation_id: currentOperation(tx, changeset.id)!.id } : {}),
        }
      })
    },

    // Internal hook used by shutdown/recovery tests to declare that a writer can no longer write.
    releaseWriter(operationId: string, at = clock()) {
      transaction(tx => tx.workspaceApply.updateOperation(operationId, {
        writerReleasedAt: at, updatedAt: at,
      }))
    },

    applyOperation,
  }
}

export type WorkspaceChangeOperations = ReturnType<typeof createWorkspaceChangeOperations>

