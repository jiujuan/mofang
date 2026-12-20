// Workspace directory use cases: host-issued one-time grants, versioned binding, trust decisions,
// isolation policy settings and occupancy visibility.
import {
  bindDirectoryOperation, directoryGrantViewSchema, directoryStatusOperation, setIsolationPolicyOperation,
  trustDirectoryOperation, type CommandMetadata, type DirectoryGrantView, type OperationInput,
  type OperationOutput,
} from '@mofang/contracts/public'
import { PlatformError } from '../kernel/errors.js'
import type { LocalSession } from '../identity/local-identity.js'
import type { DirectoryGrantPurpose } from '../workspaces/directory-repo.js'
import { directoryIdentityFingerprint } from '../workspaces/directory.js'
import { acceptCommand } from './accept-command.js'
import { createDirectoryBindings, type DirectoryBindingDeps } from './directory-binding.js'
import { createMemberAccess } from './member-access.js'

export type DirectoryDependencies = DirectoryBindingDeps

const DEFAULT_GRANT_TTL_MS = 5 * 60_000

export interface IssueDirectoryGrantInput {
  path: string
  purpose: DirectoryGrantPurpose
  workspace_id?: string
  display_name?: string
}

export function createDirectoryGrants(deps: DirectoryDependencies) {
  const { clock, newId, hash } = deps
  const bindings = createDirectoryBindings(deps)
  const { forMember, ownedWorkspace } = createMemberAccess(deps)

  function issueGrant(session: LocalSession, input: IssueDirectoryGrantInput): DirectoryGrantView {
    if (typeof input?.path !== 'string' || input.path.length === 0 || input.path.length > 4096) {
      throw new PlatformError('MALFORMED_REQUEST', [{ field: 'path', code: 'invalid' }])
    }
    if (input.purpose !== 'create' && input.purpose !== 'bind') {
      throw new PlatformError('MALFORMED_REQUEST', [{ field: 'purpose', code: 'invalid' }])
    }
    if (input.purpose === 'bind' && (typeof input.workspace_id !== 'string' || input.workspace_id.length === 0)) {
      throw new PlatformError('MALFORMED_REQUEST', [{ field: 'workspace_id', code: 'required' }])
    }
    if (input.purpose === 'create' && input.workspace_id !== undefined) {
      throw new PlatformError('MALFORMED_REQUEST', [{ field: 'workspace_id', code: 'not_allowed' }])
    }
    return forMember(session, (tx, actorId) => {
      const now = clock()
      if (input.purpose === 'bind') ownedWorkspace(tx, actorId, input.workspace_id!)
      const inspection = bindings.host.inspect(input.path)
      if (inspection.status !== 'available') throw new PlatformError('DIRECTORY_UNAVAILABLE')
      const token = newId()
      const expiresAt = now + DEFAULT_GRANT_TTL_MS
      const displayName = input.display_name ?? inspection.identity.displayName
      const view = directoryGrantViewSchema.parse({
        grant_id: token, display_name: displayName, expires_at: new Date(expiresAt).toISOString(),
      })
      tx.directories.addGrant({
        tokenHash: hash(token), ownerId: actorId, deviceId: bindings.currentDevice(),
        sessionRef: bindings.sessionRef(session), purpose: input.purpose,
        targetWorkspaceId: input.purpose === 'bind' ? input.workspace_id! : null,
        canonicalPath: inspection.identity.canonicalPath,
        directoryIdentity: directoryIdentityFingerprint(inspection.identity.volumeId, inspection.identity.objectId),
        displayName: view.display_name, expiresAt, consumedAt: null, createdAt: now,
      })
      bindings.recordAudit(tx, {
        actorId, role: 'System', operation: 'directory.grant', objectId: input.workspace_id ?? 'create',
        outcome: 'issued', reasonCode: input.purpose, now,
      })
      return view
    })
  }

  return { issueGrant }
}

export type DirectoryGrants = ReturnType<typeof createDirectoryGrants>

export function createDirectoryOperations(deps: DirectoryDependencies) {
  const { clock, newId, hash } = deps
  const bindings = createDirectoryBindings(deps)
  const { forMember, ownedWorkspace } = createMemberAccess(deps)

  function replayState(previous: { receiptJson: string }): OperationOutput<typeof bindDirectoryOperation> {
    return JSON.parse(previous.receiptJson)
  }

  return {
    bindSelectedDirectory: bindings.bindSelectedDirectory,
    bindDirectory(session: LocalSession, input: OperationInput<typeof bindDirectoryOperation>, metadata: CommandMetadata) {
      const parsed = bindDirectoryOperation.input.parse(input)
      return forMember(session, (tx, actorId, role) => acceptCommand(tx.requests, {
        actorId, role, operation: bindDirectoryOperation.name, idempotencyKey: metadata.idempotency_key,
        requestHash: hash(JSON.stringify([parsed.workspace_id, parsed.expected_revision, parsed.grant_id])),
      }, clock, newId, (_resourceId, previous) => replayState(previous), now => {
        ownedWorkspace(tx, actorId, parsed.workspace_id)
        const state = bindings.bindSelectedDirectory(tx, {
          actorId, role, session, workspaceId: parsed.workspace_id, grantId: parsed.grant_id,
          expectedRevision: parsed.expected_revision, grantPurpose: 'bind', now, operation: bindDirectoryOperation.name,
        })
        return { resourceId: parsed.workspace_id, result: state }
      }))
    },
    trustDirectory(session: LocalSession, input: OperationInput<typeof trustDirectoryOperation>, metadata: CommandMetadata) {
      const parsed = trustDirectoryOperation.input.parse(input)
      return forMember(session, (tx, actorId, role) => acceptCommand(tx.requests, {
        actorId, role, operation: trustDirectoryOperation.name, idempotencyKey: metadata.idempotency_key,
        requestHash: hash(JSON.stringify([
          parsed.workspace_id, parsed.directory_id ?? null, parsed.expected_revision, parsed.decision,
        ])),
      }, clock, newId, (_resourceId, previous) => replayState(previous), now => {
        ownedWorkspace(tx, actorId, parsed.workspace_id)
        const deviceId = bindings.currentDevice()
        const pointer = tx.directories.findPointer(actorId, parsed.workspace_id, deviceId)
        if (!pointer || pointer.revision !== parsed.expected_revision) throw new PlatformError('REVISION_CONFLICT')
        if (parsed.directory_id !== undefined && parsed.directory_id !== pointer.currentDirectoryVersionId) {
          throw new PlatformError('REVISION_CONFLICT')
        }
        const binding = bindings.findBinding(tx, actorId, pointer)
        if (!binding) throw new PlatformError('DIRECTORY_UNAVAILABLE')
        const observed = bindings.observe(tx, binding, now)
        const current = observed.authorization
        if (parsed.decision === 'trusted' && current.availability !== 'available') {
          throw new PlatformError('DIRECTORY_UNAVAILABLE')
        }
        const nextAuthorization = tx.directories.updateAuthorization(binding.version.id, current.trustRevision, {
          trustState: parsed.decision === 'trusted' ? 'trusted' : parsed.decision === 'revoked' ? 'revoked' : 'untrusted',
          trustRevision: current.trustRevision + 1,
          updatedAt: now,
        })
        if (!nextAuthorization) throw new PlatformError('INTERNAL_ERROR')
        const nextPointer = tx.directories.updatePointer(actorId, parsed.workspace_id, deviceId, pointer.revision, {
          updatedAt: now,
        })
        if (!nextPointer) throw new PlatformError('REVISION_CONFLICT')
        bindings.recordAudit(tx, {
          actorId, role, operation: trustDirectoryOperation.name, objectId: binding.version.id,
          outcome: parsed.decision, reasonCode: 'trust_decision', now,
        })
        return {
          resourceId: parsed.workspace_id,
          result: bindings.workspaceState(tx, actorId, nextPointer, {
            pointer: nextPointer, version: binding.version, authorization: nextAuthorization,
          }),
        }
      }))
    },
    setIsolationPolicy(session: LocalSession, input: OperationInput<typeof setIsolationPolicyOperation>,
      metadata: CommandMetadata) {
      const parsed = setIsolationPolicyOperation.input.parse(input)
      return forMember(session, (tx, actorId, role) => acceptCommand(tx.requests, {
        actorId, role, operation: setIsolationPolicyOperation.name, idempotencyKey: metadata.idempotency_key,
        requestHash: hash(JSON.stringify([
          parsed.workspace_id, parsed.expected_revision, parsed.isolation_policy,
        ])),
      }, clock, newId, (_resourceId, previous) => replayState(previous), now => {
        ownedWorkspace(tx, actorId, parsed.workspace_id)
        const deviceId = bindings.currentDevice()
        const pointer = tx.directories.findPointer(actorId, parsed.workspace_id, deviceId)
        if (!pointer || pointer.revision !== parsed.expected_revision) throw new PlatformError('REVISION_CONFLICT')
        const binding = bindings.findBinding(tx, actorId, pointer)
        if (!binding) throw new PlatformError('DIRECTORY_UNAVAILABLE')
        const nextPointer = tx.directories.updatePointer(actorId, parsed.workspace_id, deviceId, pointer.revision, {
          isolationPolicy: parsed.isolation_policy, updatedAt: now,
        })
        if (!nextPointer) throw new PlatformError('REVISION_CONFLICT')
        bindings.recordAudit(tx, {
          actorId, role, operation: setIsolationPolicyOperation.name, objectId: binding.version.id,
          outcome: 'policy_set', reasonCode: parsed.isolation_policy, now,
        })
        return {
          resourceId: parsed.workspace_id,
          result: bindings.workspaceState(tx, actorId, nextPointer, {
            pointer: nextPointer, version: binding.version, authorization: binding.authorization,
          }),
        }
      }))
    },
    directoryStatus(session: LocalSession, input: OperationInput<typeof directoryStatusOperation>):
      OperationOutput<typeof directoryStatusOperation> {
      const parsed = directoryStatusOperation.input.parse(input)
      return forMember(session, (tx, actorId) => {
        const workspace = ownedWorkspace(tx, actorId, parsed.workspace_id)
        const deviceId = bindings.currentDevice()
        const pointer = tx.directories.findPointer(actorId, workspace.id, deviceId)
        if (!pointer) return { workspace_id: workspace.id, pending_binding: true, occupied_workspaces: [] }
        const binding = bindings.findBinding(tx, actorId, pointer)
        if (!binding) throw new PlatformError('INTERNAL_ERROR')
        const observed = bindings.observe(tx, binding, clock())
        // Occupancy only lists workspaces the caller can already read; other owners' bindings stay hidden.
        const occupied = tx.directories.listPointersByDevice(deviceId)
          .filter(other => other.ownerId === actorId && other.workspaceId !== workspace.id)
          .flatMap(other => {
            const version = tx.directories.findVersion(actorId, other.currentDirectoryVersionId)
            if (!version || version.canonicalPath !== observed.version.canonicalPath) return []
            const owned = tx.workspaces.findOwned(actorId, other.workspaceId)
            return owned ? [{ workspace_id: owned.id, name: owned.name }] : []
          })
          .slice(0, 16)
        return {
          workspace_id: workspace.id, pending_binding: false,
          directory: bindings.view(observed), occupied_workspaces: occupied,
        }
      })
    },
  }
}

export type DirectoryOperations = ReturnType<typeof createDirectoryOperations>
