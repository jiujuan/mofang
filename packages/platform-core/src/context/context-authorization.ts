import type { TaskContextSpec, TaskContextSpecV2 } from '@mofang/contracts/internal'
import type { LocalTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { parseContextSpecJson } from './context-snapshot.js'

export interface ContextAuthorizationFacts {
  actorId: string
  instanceId: string
  workspaceId: string
  authVersion: number
  securityEpoch: number
  ownedWorkspace: boolean
}

export function contextAuthorization(input: {
  actorId: string
  workspaceId: string
  authVersion: number
  securityEpoch: number
  checkedAt: number
  basis?: TaskContextSpecV2['authorization']['basis']
}): TaskContextSpecV2['authorization'] {
  return {
    basis: input.basis ?? 'local_session',
    actor_id: input.actorId,
    workspace_id: input.workspaceId,
    auth_version: input.authVersion,
    security_epoch: input.securityEpoch,
    checked_at: new Date(input.checkedAt).toISOString(),
  }
}

export function verifyContextAuthorization(spec: TaskContextSpec, facts: ContextAuthorizationFacts): boolean {
  if (facts.actorId !== spec.actor_id || facts.instanceId !== spec.instance_id ||
      facts.workspaceId !== spec.workspace_id || facts.authVersion !== spec.auth_version ||
      facts.securityEpoch !== spec.security_epoch || !facts.ownedWorkspace) return false
  // v1 snapshots predate the explicit authorization basis; identity/version/workspace checks still apply.
  if (!('schema_version' in spec)) return true
  const authorization = spec.authorization
  if (authorization.actor_id !== facts.actorId || authorization.workspace_id !== facts.workspaceId ||
      authorization.auth_version !== facts.authVersion || authorization.security_epoch !== facts.securityEpoch) return false
  if (authorization.basis === 'local_session' || authorization.basis === 'ownership') return true
  // Grant checks arrive with the grant policy; fail closed until then.
  return false
}

// Single authorization check for context snapshots, used by scheduling and other dispatchers.
export function authorizeTaskContext(tx: LocalTransaction, row: TaskRecord, session: LocalSession): boolean {
  const actor = authorizeLocalSession(tx.identity.account(), session)
  if (!actor || actor.actorId !== row.task.ownerId) return false
  let spec: TaskContextSpec
  try {
    spec = parseContextSpecJson(row.contextJson)
  } catch {
    return false
  }
  const ownedWorkspace = Boolean(tx.workspaces.findOwned(actor.actorId, row.task.workspaceId))
  return verifyContextAuthorization(spec, {
    actorId: actor.actorId,
    instanceId: actor.instanceId,
    workspaceId: row.task.workspaceId,
    authVersion: session.authVersion,
    securityEpoch: session.securityEpoch,
    ownedWorkspace,
  })
}
