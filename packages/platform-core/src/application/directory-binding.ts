// Directory binding service shared by workspace and task use cases: observation, trust checks,
// lazy legacy default binding and task-pinned authorization verification.
import type { WorkspaceDirectory, WorkspaceDirectoryState } from '@mofang/contracts/public'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { PlatformError } from '../kernel/errors.js'
import type { LocalSession } from '../identity/local-identity.js'
import type { LocalRole } from '../identity/identity-repo.js'
import type { WorkspaceRecord } from '../workspaces/workspaces-repo.js'
import type {
  DirectoryAuthorizationRecord, DirectoryBindingRecord, DirectoryGrantPurpose, DirectoryGrantRecord,
  DirectoryTrustState, WorkspaceDirectoryPointerRecord,
  WorkspaceDirectoryVersionRecord, DirectoryRepo,
} from '../workspaces/directory-repo.js'
import type { TaskWorkspaceRepo } from '../workspaces/task-workspace-repo.js'
import type { DirectoryHostPort, DirectoryInspection } from '../workspaces/directory-host.js'
import {
  directoryIdentityFingerprint, nestedBindingRoots, publicDirectoryTrust, resolveWorkspaceMode,
  sameDirectoryIdentity, type DirectoryIdentity,
} from '../workspaces/directory.js'
import { LOCAL_DEVICE_ID } from '../workspaces/workspaces-repo.js'

export interface DirectoryBindingDeps extends ServiceDependencies {
  directoryHost?: DirectoryHostPort
  deviceId?: () => string
}

const unavailableHost: DirectoryHostPort = {
  inspect: () => ({ status: 'unavailable' }),
  ensureDefault: () => ({ status: 'unavailable' }),
}

export interface AuditInput {
  actorId: string
  role: LocalRole | 'System'
  operation: string
  objectId: string
  outcome: string
  reasonCode: string
  now: number
  objectType?: string
}

export function createDirectoryBindings(deps: DirectoryBindingDeps) {
  const { clock, newId, hash } = deps
  const host = deps.directoryHost ?? unavailableHost
  const currentDevice = deps.deviceId ?? (() => LOCAL_DEVICE_ID)

  function sessionRef(session: LocalSession): string {
    return `${session.instanceId}:${session.credentialRef}`
  }

  function view(binding: DirectoryBindingRecord): WorkspaceDirectory {
    return {
      directory_id: binding.version.id,
      display_name: binding.version.displayName,
      kind: binding.version.kind,
      trust: publicDirectoryTrust(binding.authorization),
      isolation_policy: binding.pointer.isolationPolicy,
      resolved_mode: resolveWorkspaceMode(binding.pointer.isolationPolicy),
      revision: binding.pointer.revision,
    }
  }

  function findBinding(tx: { directories: DirectoryRepo }, ownerId: string,
    pointer: WorkspaceDirectoryPointerRecord): DirectoryBindingRecord | undefined {
    const version = tx.directories.findVersion(ownerId, pointer.currentDirectoryVersionId)
    const authorization = tx.directories.findAuthorization(pointer.currentDirectoryVersionId)
    if (!version || !authorization) return undefined
    return { pointer, version, authorization }
  }

  function updateAuthorization(tx: { directories: DirectoryRepo }, binding: DirectoryBindingRecord,
    patch: { trustState?: DirectoryTrustState; availability?: DirectoryAuthorizationRecord['availability']; trustRevision?: number },
    now: number): DirectoryBindingRecord {
    const updated = tx.directories.updateAuthorization(binding.version.id, binding.authorization.trustRevision, {
      ...patch, updatedAt: now,
    })
    if (!updated) throw new PlatformError('INTERNAL_ERROR')
    return { ...binding, authorization: updated }
  }

  // Probes the host directory, persisting availability changes and invalidating authorization when the
  // same path now resolves to a different directory object. Trust decisions alone bump trust_revision.
  function observe(tx: { directories: DirectoryRepo }, binding: DirectoryBindingRecord, now: number): DirectoryBindingRecord {
    const inspection: DirectoryInspection = host.inspect(binding.version.canonicalPath)
    const authorization = binding.authorization
    if (inspection.status === 'missing') {
      if (authorization.availability === 'missing') return binding
      return updateAuthorization(tx, binding, { availability: 'missing' }, now)
    }
    if (inspection.status === 'unavailable') {
      if (authorization.availability === 'unavailable') return binding
      return updateAuthorization(tx, binding, { availability: 'unavailable' }, now)
    }
    const matches = inspection.identity.canonicalPath === binding.version.canonicalPath &&
      sameDirectoryIdentity(binding.version.directoryIdentity, inspection.identity.volumeId, inspection.identity.objectId)
    if (!matches) {
      if (authorization.trustState === 'revoked' && authorization.availability === 'unavailable') return binding
      return updateAuthorization(tx, binding, {
        trustState: 'revoked', availability: 'unavailable',
        ...(authorization.trustState === 'revoked' ? {} : { trustRevision: authorization.trustRevision + 1 }),
      }, now)
    }
    if (authorization.availability !== 'available') {
      return updateAuthorization(tx, binding, { availability: 'available' }, now)
    }
    return binding
  }

  function requireTrusted(tx: { directories: DirectoryRepo }, ownerId: string, pointer: WorkspaceDirectoryPointerRecord,
    now: number): DirectoryBindingRecord {
    const binding = findBinding(tx, ownerId, pointer)
    if (!binding) throw new PlatformError('DIRECTORY_UNAVAILABLE')
    const observed = observe(tx, binding, now)
    if (observed.authorization.availability !== 'available') throw new PlatformError('DIRECTORY_UNAVAILABLE')
    if (observed.authorization.trustState !== 'trusted') throw new PlatformError('DIRECTORY_UNTRUSTED')
    return observed
  }

  function recordAudit(tx: LocalTransaction, input: AuditInput) {
    tx.audit.add({
      id: newId(), actorId: input.actorId, role: input.role, operation: input.operation,
      objectType: input.objectType ?? 'workspace_directory', objectId: input.objectId,
      outcome: input.outcome, reasonCode: input.reasonCode, createdAt: input.now,
    })
  }

  // Consumes a host-issued one-time grant inside the caller's transaction after rechecking its scope,
  // expiry, purpose/target and the physical identity of the selected path.
  function consumeGrant(tx: LocalTransaction, input: {
    actorId: string
    session: LocalSession
    deviceId: string
    purpose: DirectoryGrantPurpose
    grantId: string
    workspaceId: string
    now: number
  }): { grant: DirectoryGrantRecord; identity: DirectoryIdentity } {
    const grant = tx.directories.findGrant(hash(input.grantId))
    const expectedTarget = input.purpose === 'bind' ? input.workspaceId : null
    if (!grant || grant.ownerId !== input.actorId || grant.deviceId !== input.deviceId ||
        grant.sessionRef !== sessionRef(input.session) || grant.purpose !== input.purpose ||
        grant.targetWorkspaceId !== expectedTarget || grant.consumedAt !== null || grant.expiresAt <= input.now) {
      throw new PlatformError('DIRECTORY_GRANT_INVALID')
    }
    const inspection = host.inspect(grant.canonicalPath)
    if (inspection.status !== 'available' ||
        inspection.identity.canonicalPath !== grant.canonicalPath ||
        !sameDirectoryIdentity(grant.directoryIdentity, inspection.identity.volumeId, inspection.identity.objectId)) {
      throw new PlatformError('DIRECTORY_GRANT_INVALID')
    }
    if (!tx.directories.consumeGrant(grant.tokenHash, input.now)) throw new PlatformError('DIRECTORY_GRANT_INVALID')
    return { grant, identity: inspection.identity }
  }

  function assertNoNestedBinding(tx: LocalTransaction, deviceId: string, workspaceId: string, candidatePath: string) {
    for (const pointer of tx.directories.listPointersByDevice(deviceId)) {
      if (pointer.workspaceId === workspaceId) continue
      const version = tx.directories.findVersion(pointer.ownerId, pointer.currentDirectoryVersionId)
      if (!version) continue
      if (nestedBindingRoots(candidatePath, version.canonicalPath)) throw new PlatformError('WORKSPACE_CONFLICT')
    }
  }

  function createVersionBinding(tx: LocalTransaction, input: {
    actorId: string
    workspaceId: string
    deviceId: string
    kind: WorkspaceDirectoryVersionRecord['kind']
    identity: DirectoryIdentity
    trustState: DirectoryTrustState
    displayName?: string
    now: number
  }): { version: WorkspaceDirectoryVersionRecord; authorization: DirectoryAuthorizationRecord } {
    const version = tx.directories.addVersion({
      id: newId(), workspaceId: input.workspaceId, ownerId: input.actorId, deviceId: input.deviceId,
      kind: input.kind, canonicalPath: input.identity.canonicalPath,
      displayName: input.displayName ?? input.identity.displayName,
      directoryIdentity: directoryIdentityFingerprint(input.identity.volumeId, input.identity.objectId),
      createdAt: input.now,
    })
    const authorization = tx.directories.addAuthorization({
      directoryVersionId: version.id, trustState: input.trustState, trustRevision: 1,
      availability: 'available', updatedAt: input.now,
    })
    return { version, authorization }
  }

  // Initializes the platform-managed default directory for a workspace on the current device and marks it
  // trusted; unverifiable pre-existing directories fail instead of being adopted.
  function ensureDefaultBinding(tx: LocalTransaction, input: {
    actorId: string
    role: LocalRole | 'System'
    workspace: WorkspaceRecord
    now: number
    reasonCode: string
    operation?: string
  }): DirectoryBindingRecord {
    const deviceId = currentDevice()
    const inspection = host.ensureDefault(input.workspace.id, input.actorId, input.workspace.name)
    if (inspection.status !== 'available') throw new PlatformError('DIRECTORY_UNAVAILABLE')
    const { version, authorization } = createVersionBinding(tx, {
      actorId: input.actorId, workspaceId: input.workspace.id, deviceId, kind: 'default',
      identity: inspection.identity, trustState: 'trusted', displayName: input.workspace.name, now: input.now,
    })
    const pointer = tx.directories.addPointer({
      workspaceId: input.workspace.id, ownerId: input.actorId, deviceId,
      currentDirectoryVersionId: version.id, isolationPolicy: 'parallel', revision: 1,
      createdAt: input.now, updatedAt: input.now,
    })
    recordAudit(tx, {
      actorId: input.actorId, role: input.role, operation: input.operation ?? 'workspaces.bindDirectory',
      objectId: version.id, outcome: 'applied', reasonCode: input.reasonCode, now: input.now,
    })
    return { pointer, version, authorization }
  }

  // Resolves the current-device binding required before accepting new work. Legacy workspaces without any
  // binding on this device lazily receive the default binding; workspaces bound only elsewhere require selection.
  // Without a host capability the platform keeps the pre-directory compatible path (undefined).
  function requireTaskBinding(tx: LocalTransaction, actorId: string, workspaceId: string, now: number,
    role: LocalRole | 'System' = 'System'): DirectoryBindingRecord | undefined {
    const deviceId = currentDevice()
    const pointer = tx.directories.findPointer(actorId, workspaceId, deviceId)
    if (pointer) return requireTrusted(tx, actorId, pointer, now)
    const otherDevices = tx.directories.findPointerByWorkspace(actorId, workspaceId)
    if (otherDevices.length > 0) throw new PlatformError('DIRECTORY_UNAVAILABLE')
    if (!deps.directoryHost) return undefined
    const workspace = tx.workspaces.findOwned(actorId, workspaceId)
    if (!workspace) throw new PlatformError('RESOURCE_NOT_FOUND')
    const created = ensureDefaultBinding(tx, {
      actorId, role, workspace, now, reasonCode: 'legacy_default_backfill', operation: 'workspaces.submitDirectory',
    })
    return requireTrusted(tx, actorId, created.pointer, now)
  }

  // Continue/retry must use the task's frozen binding version and trust revision; legacy tasks without a
  // pinned row keep their pre-directory compatible path.
  function requirePinnedTaskBinding(tx: { directories: DirectoryRepo; taskWorkspaces: TaskWorkspaceRepo }, actorId: string, taskId: string, workspaceId: string,
    now: number): void {
    const pinned = tx.taskWorkspaces.find(taskId)
    if (!pinned) return
    const pointer = tx.directories.findPointer(actorId, workspaceId, currentDevice())
    if (!pointer || pointer.currentDirectoryVersionId !== pinned.directoryVersionId) {
      throw new PlatformError('DIRECTORY_UNAVAILABLE')
    }
    const binding = requireTrusted(tx, actorId, pointer, now)
    if (binding.authorization.trustRevision !== pinned.trustRevision) {
      throw new PlatformError(binding.authorization.trustState === 'trusted' ? 'DIRECTORY_UNAVAILABLE' : 'DIRECTORY_UNTRUSTED')
    }
  }

  // Creates and binds a selected directory after validating a one-time grant in the same transaction. Rebinding
  // revokes the previous version authorization and advances the pointer revision; first bind expects revision 0.
  function bindSelectedDirectory(tx: LocalTransaction, input: {
    actorId: string
    role: LocalRole
    session: LocalSession
    workspaceId: string
    grantId: string
    now: number
    operation: string
    expectedRevision?: number
    grantPurpose?: DirectoryGrantPurpose
  }): WorkspaceDirectoryState {
    const deviceId = currentDevice()
    const pointer = tx.directories.findPointer(input.actorId, input.workspaceId, deviceId)
    if (pointer) {
      if (input.expectedRevision !== undefined && pointer.revision !== input.expectedRevision) {
        throw new PlatformError('REVISION_CONFLICT')
      }
    } else if (input.expectedRevision !== undefined && input.expectedRevision !== 0) {
      throw new PlatformError('REVISION_CONFLICT')
    }
    const consumed = consumeGrant(tx, {
      actorId: input.actorId, session: input.session, deviceId, purpose: input.grantPurpose ?? 'bind',
      grantId: input.grantId, workspaceId: input.workspaceId, now: input.now,
    })
    assertNoNestedBinding(tx, deviceId, input.workspaceId, consumed.identity.canonicalPath)
    const created = createVersionBinding(tx, {
      actorId: input.actorId, workspaceId: input.workspaceId, deviceId, kind: 'selected',
      identity: consumed.identity, trustState: 'untrusted', now: input.now,
    })
    let nextPointer: WorkspaceDirectoryPointerRecord
    if (pointer) {
      const old = tx.directories.findAuthorization(pointer.currentDirectoryVersionId)
      if (old) {
        const revoked = tx.directories.updateAuthorization(pointer.currentDirectoryVersionId, old.trustRevision, {
          trustState: 'revoked',
          ...(old.trustState === 'revoked' ? {} : { trustRevision: old.trustRevision + 1 }),
          updatedAt: input.now,
        })
        if (!revoked) throw new PlatformError('INTERNAL_ERROR')
      }
      const updated = tx.directories.updatePointer(input.actorId, input.workspaceId, deviceId, pointer.revision, {
        currentDirectoryVersionId: created.version.id, updatedAt: input.now,
      })
      if (!updated) throw new PlatformError('REVISION_CONFLICT')
      nextPointer = updated
    } else {
      nextPointer = tx.directories.addPointer({
        workspaceId: input.workspaceId, ownerId: input.actorId, deviceId,
        currentDirectoryVersionId: created.version.id, isolationPolicy: 'parallel', revision: 1,
        createdAt: input.now, updatedAt: input.now,
      })
    }
    recordAudit(tx, {
      actorId: input.actorId, role: input.role, operation: input.operation, objectId: created.version.id,
      outcome: pointer ? 'rebound' : 'bound', reasonCode: 'grant_consumed', now: input.now,
    })
    return workspaceState(tx, input.actorId, nextPointer, {
      pointer: nextPointer, version: created.version, authorization: created.authorization,
    })
  }

  // Read-only projection for a workspace view: omitted when no current-device binding exists.
  function workspaceDirectory(tx: LocalTransaction, actorId: string, workspaceId: string): WorkspaceDirectory | undefined {
    const pointer = tx.directories.findPointer(actorId, workspaceId, currentDevice())
    if (!pointer) return undefined
    const binding = findBinding(tx, actorId, pointer)
    if (!binding) return undefined
    return view(observe(tx, binding, clock()))
  }

  function workspaceState(_tx: LocalTransaction, _actorId: string, pointer: WorkspaceDirectoryPointerRecord,
    binding: DirectoryBindingRecord): WorkspaceDirectoryState {
    return { workspace_id: pointer.workspaceId, revision: pointer.revision, directory: view(binding) }
  }

  return {
    host,
    currentDevice,
    sessionRef,
    view,
    findBinding,
    observe,
    requireTrusted,
    consumeGrant,
    createVersionBinding,
    bindSelectedDirectory,
    ensureDefaultBinding,
    requireTaskBinding,
    requirePinnedTaskBinding,
    recordAudit,
    workspaceDirectory,
    workspaceState,
  }
}

export type DirectoryBindings = ReturnType<typeof createDirectoryBindings>
