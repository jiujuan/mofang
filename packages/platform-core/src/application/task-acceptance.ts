import { piTaskSpecSchema, type TaskContextSpecV2 } from '@mofang/contracts/internal'
import { inspectInputRefs } from '../context/context-builder.js'
import { assembleTurnContext, type TurnContextRequest } from '../context/context-repo.js'
import { createContextSnapshot } from '../context/context-snapshot.js'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalRole } from '../identity/identity-repo.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import type { AcceptedTask, TaskRecord } from '../tasks/task-repo.js'
import type { PiCatalog } from './pi-catalog.js'
import { inputNameKey } from '../workspaces/input-ref.js'
import { PlatformError } from './platform-error.js'
import type { WorkspaceDependencies } from './workspaces.js'

export type TaskContextInput = TurnContextRequest

// The context module owns assembly; tests or future adapters may still inject a specialized assembler.
export type TaskContextAssembler = (tx: LocalTransaction, input: TaskContextInput) => TaskContextSpecV2

export interface TaskAcceptanceDeps extends WorkspaceDependencies {
  catalog: Pick<PiCatalog, 'prepareActiveBinding' | 'preparePinnedBinding'>
  context?: TaskContextAssembler
}

type VerifyBinding = Awaited<ReturnType<PiCatalog['prepareActiveBinding']>>
export type ActiveBindingCheck = { ok: true; verify: VerifyBinding } | { ok: false; error: unknown }

export function createTaskAcceptance(deps: TaskAcceptanceDeps) {
  const { transaction, clock, newId, hash, catalog } = deps
  const contextAssembler: TaskContextAssembler = deps.context ??
    ((tx, input) => assembleTurnContext(tx, input, hash).snapshot)

  function forMember<Result>(session: LocalSession, run: (tx: LocalTransaction, actorId: string, role: LocalRole) =>
    Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ) {
    return transaction<Result>(tx => {
      const actor = requireLocalActor(tx.identity.account(), session, 'workbench.use')
      return run(tx, actor.actorId, actor.activeRole)
    })
  }

  function ownedSpace(tx: LocalTransaction, actorId: string, id: string) {
    if (!tx.workspaces.findOwned(actorId, id)) throw new PlatformError('RESOURCE_NOT_FOUND')
  }

  function ownedTask(tx: LocalTransaction, actorId: string, id: string) {
    const task = tx.tasks.findOwned(actorId, id)
    if (!task) throw new PlatformError('RESOURCE_NOT_FOUND')
    ownedSpace(tx, actorId, task.task.workspaceId)
    return task
  }

  function taskSpec(row: TaskRecord) {
    const parsed = piTaskSpecSchema.safeParse(JSON.parse(row.specJson))
    if (!parsed.success) throw new PlatformError('INVALID_MODEL_BINDING')
    return parsed.data
  }

  function contextFor(tx: LocalTransaction, input: TaskContextInput): TaskContextSpecV2 {
    return contextAssembler(tx, input)
  }

  function snapshotsFor(content: {
    spec: unknown
    context: TaskContextSpecV2
    policy: unknown
    environment: unknown
  }): AcceptedTask['snapshots'] {
    const kinds = ['spec', 'context', 'policy', 'environment'] as const
    return kinds.map(kind => {
      if (kind === 'context') {
        const snapshot = createContextSnapshot(content.context, hash)
        return {
          id: newId(), kind, schemaVersion: snapshot.schemaVersion, contentJson: snapshot.contentJson,
          digest: snapshot.digest,
        }
      }
      const contentJson = JSON.stringify(content[kind])
      return {
        id: newId(), kind, schemaVersion: 1, contentJson, digest: hash(contentJson),
      }
    })
  }

  function probeActiveBinding(session: LocalSession, selection: Parameters<PiCatalog['prepareActiveBinding']>[1]): Promise<ActiveBindingCheck> {
    return catalog.prepareActiveBinding(session, selection).then(
      verify => ({ ok: true as const, verify }),
      (error: unknown) => ({ ok: false as const, error }),
    )
  }

  // Same-turn retry keeps the task's fixed binding, so it rechecks that pinned release instead of the active one.
  function probePinnedBinding(session: LocalSession, pinned: Parameters<PiCatalog['preparePinnedBinding']>[1]): Promise<ActiveBindingCheck> {
    return catalog.preparePinnedBinding(session, pinned).then(
      verify => ({ ok: true as const, verify }),
      (error: unknown) => ({ ok: false as const, error }),
    )
  }

  function checkTurnInputRefs(tx: LocalTransaction, actorId: string, workspaceId: string,
    inputRefs: readonly string[], now: number) {
    const records = inputRefs.length ? tx.context.inputRefs([...inputRefs]) : []
    const inspected = inspectInputRefs({
      actorId, workspaceId, checkedAt: now, requested: inputRefs.map(id => ({ id })), records,
    })
    if (inspected.errors.length) throw new PlatformError('INPUT_REF_UNAVAILABLE', inspected.errors)
    const names = new Set<string>()
    inspected.refs.forEach((ref, index) => {
      const key = inputNameKey(ref.name)
      if (names.has(key)) {
        throw new PlatformError('INPUT_NAME_CONFLICT', [{ field: `input_refs[${index}]`, code: 'duplicate_name' }])
      }
      names.add(key)
    })
    return inspected.refs
  }

  function preflightInputRefs(session: LocalSession, workspaceId: string, inputRefs: readonly string[]) {
    if (!inputRefs.length) return
    forMember(session, (tx, actorId) => {
      ownedSpace(tx, actorId, workspaceId)
      checkTurnInputRefs(tx, actorId, workspaceId, inputRefs, clock())
    })
  }

  function turnInputsFor(context: TaskContextSpecV2, taskId: string, workspaceId: string) {
    const names = new Set<string>()
    return context.input_refs.map((ref, position) => {
      const nameKey = inputNameKey(ref.name)
      if (names.has(nameKey)) {
        throw new PlatformError('INPUT_NAME_CONFLICT', [{ field: `input_refs[${position}]`, code: 'duplicate_name' }])
      }
      names.add(nameKey)
      return {
        taskId, workspaceId, inputId: ref.input_id, position, nameKey, sha256: ref.sha256,
      }
    })
  }

  return {
    forMember, ownedSpace, ownedTask, taskSpec, contextFor, snapshotsFor, probeActiveBinding, probePinnedBinding,
    preflightInputRefs, turnInputsFor,
  }
}
