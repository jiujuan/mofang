import { piTaskSpecSchema, type TaskContextSpecV2 } from '@mofang/contracts/internal'
import { inspectInputRefs } from '../context/context-builder.js'
import { assembleTurnContext, type TurnContextRequest } from '../context/context-repo.js'
import { createContextSnapshot } from '../context/context-snapshot.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import type { LocalSession } from '../identity/local-identity.js'
import type { AcceptedTask, TaskRecord } from '../tasks/task-repo.js'
import type { PiCatalog } from './pi-catalog.js'
import { inputNameKey } from '../workspaces/input-ref.js'
import { PlatformError } from '../kernel/errors.js'
import { createMemberAccess, type MemberAccess } from './member-access.js'
import type { DirectoryBindingDeps } from './directory-binding.js'

export type TaskContextInput = TurnContextRequest

// The context module owns assembly; tests or future adapters may still inject a specialized assembler.
export type TaskContextAssembler = (tx: LocalTransaction, input: TaskContextInput) => TaskContextSpecV2

export interface TaskAcceptanceDeps extends ServiceDependencies, DirectoryBindingDeps {
  catalog: Pick<PiCatalog, 'prepareActiveBinding' | 'preparePinnedBinding' | 'prepareContinuationBinding'>
  context?: TaskContextAssembler
}

type ActiveBindingCheck = Awaited<ReturnType<PiCatalog['prepareActiveBinding']>>

export function createTaskAcceptance(deps: TaskAcceptanceDeps, access: MemberAccess = createMemberAccess(deps)) {
  const { clock, newId, hash, catalog } = deps
  const { forMember, ownedSpace, writableWorkspace, ownedTask } = access
  const contextAssembler: TaskContextAssembler = deps.context ??
    ((tx, input) => assembleTurnContext(tx, input, hash).snapshot)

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
    return catalog.prepareActiveBinding(session, selection)
  }

  // Same-turn retry keeps the task's fixed binding, so it rechecks that pinned release instead of the active one.
  function probePinnedBinding(session: LocalSession, pinned: Parameters<PiCatalog['preparePinnedBinding']>[1]): Promise<ActiveBindingCheck> {
    return catalog.preparePinnedBinding(session, pinned)
  }

  // Continuation keeps its task's fixed version, but only while that version is still the agent's current release.
  function probeContinuationBinding(session: LocalSession, pinned: Parameters<PiCatalog['prepareContinuationBinding']>[1]): Promise<ActiveBindingCheck> {
    return catalog.prepareContinuationBinding(session, pinned)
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
    forMember, ownedSpace, writableWorkspace, ownedTask, taskSpec, contextFor, snapshotsFor, probeActiveBinding, probePinnedBinding,
    probeContinuationBinding, preflightInputRefs, turnInputsFor,
  }
}

export type TaskAcceptance = ReturnType<typeof createTaskAcceptance>
