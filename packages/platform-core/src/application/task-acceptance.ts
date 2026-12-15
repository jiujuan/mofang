import { piTaskSpecSchema, type TaskContextSpecV2 } from '@mofang/contracts/internal'
import { assembleTurnContext, type TurnContextRequest } from '../context/context-repo.js'
import { createContextSnapshot } from '../context/context-snapshot.js'
import type { LocalTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import type { AcceptedTask, TaskRecord } from '../tasks/task-repo.js'
import type { PiCatalog } from './pi-catalog.js'
import { PlatformError } from './platform-error.js'
import type { WorkspaceDependencies } from './workspaces.js'

export type TaskContextInput = TurnContextRequest

// The context module owns assembly; tests or future adapters may still inject a specialized assembler.
export type TaskContextAssembler = (tx: LocalTransaction, input: TaskContextInput) => TaskContextSpecV2

export interface TaskAcceptanceDeps extends WorkspaceDependencies {
  catalog: Pick<PiCatalog, 'prepareActiveBinding'>
  context?: TaskContextAssembler
}

type VerifyBinding = Awaited<ReturnType<PiCatalog['prepareActiveBinding']>>
export type ActiveBindingCheck = { ok: true; verify: VerifyBinding } | { ok: false; error: unknown }

export function createTaskAcceptance(deps: TaskAcceptanceDeps) {
  const { transaction, newId, hash, catalog } = deps
  const contextAssembler: TaskContextAssembler = deps.context ??
    ((tx, input) => assembleTurnContext(tx, input, hash).snapshot)

  function forMember<Result>(session: LocalSession, run: (tx: LocalTransaction, actorId: string) =>
    Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ) {
    return transaction<Result>(tx => {
      const actor = authorizeLocalSession(tx.identity.account(), session)
      if (!actor) throw new PlatformError('SESSION_EXPIRED')
      return run(tx, actor.actorId)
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

  return {
    forMember, ownedSpace, ownedTask, taskSpec, contextFor, snapshotsFor, probeActiveBinding,
  }
}
