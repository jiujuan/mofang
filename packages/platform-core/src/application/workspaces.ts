// Workspace application operations: listing, creation, rename and request lookup with per-device directory projection.
import {
  bindDirectoryOperation, closeWorkspaceChangesRecoveryOperation, createWorkspaceOperation,
  renameWorkspaceOperation, resolveWorkspaceChangesOperation, setIsolationPolicyOperation,
  trustDirectoryOperation, uploadInputsOperation,
  type CommandMetadata, type listWorkspacesOperation, type lookupRequestOperation, type OperationInput,
  type OperationOutput, type Workspace,
} from '@mofang/contracts/public'
import type { LocalSession } from '../identity/local-identity.js'
import type { LocalTransaction } from '../dependencies.js'
import type { WorkspaceRecord } from '../workspaces/workspaces-repo.js'
import { acceptCommand } from './accept-command.js'
import { PlatformError } from '../kernel/errors.js'
import { createDirectoryBindings, type DirectoryBindingDeps } from './directory-binding.js'
import { createMemberAccess } from './member-access.js'

export type WorkspaceDependencies = DirectoryBindingDeps

function view(record: WorkspaceRecord, directory?: Workspace['directory']): Workspace {
  return {
    workspace_id: record.id, name: record.name, is_default: record.isDefault,
    revision: record.revision, updated_at: new Date(record.updatedAt).toISOString(),
    ...(directory ? { directory } : {}),
  }
}

export function createWorkspaceOperations(deps: WorkspaceDependencies) {
  const { transaction, clock, newId, hash } = deps
  const bindings = createDirectoryBindings(deps)
  const { forMember, ownedWorkspace, ownedTask } = createMemberAccess({ transaction })

  function viewOwned(tx: LocalTransaction, actorId: string, record: WorkspaceRecord): Workspace {
    return view(record, bindings.workspaceDirectory(tx, actorId, record.id))
  }

  function createHashBody(name: string, directory: OperationInput<typeof createWorkspaceOperation>['directory']) {
    // Keep the historical hash for requests without directory selection so stored receipts stay reusable.
    if (!directory) return [name]
    return 'grant_id' in directory ? [name, 'grant', directory.grant_id] : [name, directory.mode]
  }

  return {
    listWorkspaces(session: LocalSession, input: OperationInput<typeof listWorkspacesOperation>) {
      return forMember(session, (tx, actorId) => {
        const after = input.cursor ? tx.workspaces.findOwned(actorId, input.cursor) : undefined
        if (input.cursor && !after) throw new PlatformError('INVALID_CURSOR')
        const limit = input.limit ?? 30
        const records = tx.workspaces.listOwned(actorId, after, limit + 1)
        const page = records.slice(0, limit)
        return {
          items: page.map(record => ({
            ...viewOwned(tx, actorId, record),
            task_count: record.taskCount, delivered_count: record.deliveredCount,
          })),
          next_cursor: records.length > limit ? page.at(-1)!.id : null,
        }
      })
    },
    createWorkspace(session: LocalSession, input: OperationInput<typeof createWorkspaceOperation>, metadata: CommandMetadata) {
      const parsed = createWorkspaceOperation.input.parse(input)
      return forMember(session, (tx, actorId, role) => acceptCommand(tx.requests, {
        actorId, role, operation: createWorkspaceOperation.name, idempotencyKey: metadata.idempotency_key,
        requestHash: hash(JSON.stringify(createHashBody(parsed.name, parsed.directory))),
      }, clock, newId, id => viewOwned(tx, actorId, ownedWorkspace(tx, actorId, id)), now => {
        const workspace = tx.workspaces.add({ id: newId(), ownerId: actorId, name: parsed.name, createdAt: now })
        if (parsed.directory && 'mode' in parsed.directory) {
          bindings.ensureDefaultBinding(tx, {
            actorId, role, workspace, now, reasonCode: 'create_default', operation: createWorkspaceOperation.name,
          })
        } else if (parsed.directory) {
          bindings.bindSelectedDirectory(tx, {
            actorId, role, session, workspaceId: workspace.id, grantId: parsed.directory.grant_id,
            expectedRevision: 0, grantPurpose: 'create', now, operation: createWorkspaceOperation.name,
          })
        }
        return { resourceId: workspace.id, result: viewOwned(tx, actorId, workspace) }
      }))
    },
    renameWorkspace(session: LocalSession, input: OperationInput<typeof renameWorkspaceOperation>, metadata: CommandMetadata) {
      const { workspace_id, name, expected_revision } = renameWorkspaceOperation.input.parse(input)
      return forMember(session, (tx, actorId, role) => {
        const { workspaces, requests } = tx
        ownedWorkspace(tx, actorId, workspace_id)
        return acceptCommand(requests, {
          actorId, role, operation: renameWorkspaceOperation.name, idempotencyKey: metadata.idempotency_key,
          requestHash: hash(JSON.stringify([workspace_id, expected_revision, name])),
        }, clock, newId, id => viewOwned(tx, actorId, ownedWorkspace(tx, actorId, id)), now => {
          const workspace = workspaces.rename(actorId, workspace_id, expected_revision, name, now)
          if (!workspace) throw new PlatformError('REVISION_CONFLICT')
          return { resourceId: workspace.id, result: viewOwned(tx, actorId, workspace) }
        })
      })
    },
    lookupRequest(session: LocalSession, input: OperationInput<typeof lookupRequestOperation>): OperationOutput<typeof lookupRequestOperation> {
      return forMember(session, (tx, actorId) => {
        const { operation, idempotency_key } = input
        if (operation === resolveWorkspaceChangesOperation.name || operation === closeWorkspaceChangesRecoveryOperation.name) {
          const changeset = input.changeset_id ? tx.workspaceChanges.find(input.changeset_id) : undefined
          if (!changeset) return { status: 'not_found' } as const
          ownedTask(tx, actorId, changeset.taskId)
          const active = tx.workspaceApply.findActive(changeset.id)
          return {
            status: 'found',
            resource: {
              operation, changeset_id: changeset.id, task_id: changeset.taskId, status: changeset.status,
              ...(active ? { operation_id: active.id } : {}),
            },
          } as const
        }
        if (operation !== createWorkspaceOperation.name && operation !== renameWorkspaceOperation.name &&
          operation !== uploadInputsOperation.name && operation !== bindDirectoryOperation.name &&
          operation !== trustDirectoryOperation.name && operation !== setIsolationPolicyOperation.name) {
          throw new PlatformError('CAPABILITY_REQUIRED')
        }
        const request = tx.requests.find(actorId, operation, idempotency_key)
        if (!request || !tx.workspaces.findOwned(actorId, request.resourceId)) return { status: 'not_found' } as const
        return { status: 'found', resource: { operation, workspace_id: request.resourceId } } as const
      })
    },
  }
}
