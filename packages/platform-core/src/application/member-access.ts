// Shared transaction-scoped membership helpers: session authorization plus owned workspace and task lookups.
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { operationCapabilities, type Capability } from '../identity/capabilities.js'
import type { LocalRole } from '../identity/identity-repo.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import type { WorkspaceRecord } from '../workspaces/workspaces-repo.js'

export interface MemberAccess {
  // 用例回调都在单个事务内同步执行；实现处集中保留一处断言，把返回值适配到 RunTransaction 的非 Promise 约束。
  forMember<Result>(
    session: LocalSession,
    run: (tx: LocalTransaction, actorId: string, role: LocalRole) => Result,
  ): Result
  ownedWorkspace(tx: LocalTransaction, actorId: string, id: string): WorkspaceRecord
  // Task-accepting commands use the writable check: archived workspaces stay readable but reject new work.
  writableWorkspace(tx: LocalTransaction, actorId: string, id: string): WorkspaceRecord
  ownedSpace(tx: LocalTransaction, actorId: string, id: string): void
  ownedTask(tx: LocalTransaction, actorId: string, id: string): TaskRecord
}

export function createMemberAccess(
  deps: Pick<ServiceDependencies, 'transaction'>, capability: Capability = operationCapabilities['workspaces.list'],
): MemberAccess {
  function forMember<Result>(
    session: LocalSession,
    run: (tx: LocalTransaction, actorId: string, role: LocalRole) => Result,
  ): Result {
    return deps.transaction<Result>(tx => {
      const actor = requireLocalActor(tx.identity.account(), session, capability)
      return run(tx, actor.actorId, actor.activeRole) as
        Result & (Result extends PromiseLike<unknown> ? never : unknown)
    })
  }

  function ownedWorkspace(tx: LocalTransaction, actorId: string, id: string): WorkspaceRecord {
    const workspace = tx.workspaces.findOwned(actorId, id)
    if (!workspace) throw new PlatformError('RESOURCE_NOT_FOUND')
    return workspace
  }

  function writableWorkspace(tx: LocalTransaction, actorId: string, id: string): WorkspaceRecord {
    const workspace = ownedWorkspace(tx, actorId, id)
    if (workspace.archivedAt !== null) throw new PlatformError('WORKSPACE_ARCHIVED')
    return workspace
  }

  function ownedSpace(tx: LocalTransaction, actorId: string, id: string) {
    ownedWorkspace(tx, actorId, id)
  }

  function ownedTask(tx: LocalTransaction, actorId: string, id: string): TaskRecord {
    const task = tx.tasks.findOwned(actorId, id)
    if (!task) throw new PlatformError('RESOURCE_NOT_FOUND')
    ownedSpace(tx, actorId, task.task.workspaceId)
    return task
  }

  return { forMember, ownedWorkspace, writableWorkspace, ownedSpace, ownedTask }
}
