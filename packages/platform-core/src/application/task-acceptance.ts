import { piTaskSpecSchema, type TaskContextSpecV2 } from '@mofang/contracts/internal'
import type { LocalTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import type { AcceptedTask, TaskRecord } from '../tasks/task-repo.js'
import type { PiCatalog } from './pi-catalog.js'
import { PlatformError } from './platform-error.js'
import type { WorkspaceDependencies } from './workspaces.js'

export interface TaskContextInput {
  actorId: string
  session: LocalSession
  workspaceId: string
  taskId: string
  turnId: string
  turnNo: number
  message: { id: string; role: 'user' | 'assistant'; content: string; sequence: number; createdAt: number }
  now: number
}

// T03 replaces this placeholder through the injected context assembler; T02 records the authorization envelope only.
export type TaskContextAssembler = (tx: LocalTransaction, input: TaskContextInput) => TaskContextSpecV2

export interface TaskAcceptanceDeps extends WorkspaceDependencies {
  catalog: Pick<PiCatalog, 'prepareActiveBinding'>
  context?: TaskContextAssembler
}

type VerifyBinding = Awaited<ReturnType<PiCatalog['prepareActiveBinding']>>
export type ActiveBindingCheck = { ok: true; verify: VerifyBinding } | { ok: false; error: unknown }

function defaultContext(_tx: LocalTransaction, input: TaskContextInput): TaskContextSpecV2 {
  const authorization = {
    basis: 'local_session' as const, actor_id: input.actorId, workspace_id: input.workspaceId,
    auth_version: input.session.authVersion, security_epoch: input.session.securityEpoch,
    checked_at: new Date(input.now).toISOString(),
  }
  return {
    schema_version: 2, actor_id: input.actorId, instance_id: input.session.instanceId, workspace_id: input.workspaceId,
    auth_version: input.session.authVersion, security_epoch: input.session.securityEpoch,
    history_messages: [], input_refs: [], artifact_refs: [], authorization,
  }
}

export function createTaskAcceptance(deps: TaskAcceptanceDeps) {
  const { transaction, newId, hash, catalog } = deps
  const contextAssembler = deps.context ?? defaultContext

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
      const contentJson = JSON.stringify(content[kind])
      return {
        id: newId(), kind, schemaVersion: kind === 'context' ? 2 : 1, contentJson, digest: hash(contentJson),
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
