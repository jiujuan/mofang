// Workspace application operations: listing, creation, rename and request lookup with directory compatibility projection.
import {
  createWorkspaceOperation, renameWorkspaceOperation, uploadInputsOperation,
  type CommandMetadata, type listWorkspacesOperation, type lookupRequestOperation, type OperationInput,
  type OperationOutput, type Workspace, type WorkspaceDirectory,
} from '@mofang/contracts/public'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import type { LocalRole } from '../identity/identity-repo.js'
import type { LocalTransaction, RunTransaction } from '../dependencies.js'
import { LOCAL_DEVICE_ID, type WorkspaceDirectoryRecord, type WorkspaceRecord } from '../workspaces/workspaces-repo.js'
import { acceptCommand } from './accept-command.js'
import { PlatformError } from './platform-error.js'

export interface WorkspaceDependencies {
  transaction: RunTransaction
  clock(): number
  newId(): string
  hash(content: string): string
  deviceId?: () => string
}

function directoryView(record: WorkspaceDirectoryRecord): WorkspaceDirectory {
  return {
    directory_id: record.id,
    display_name: record.displayName,
    kind: record.kind,
    trust: record.trustState,
    isolation_policy: record.isolationPolicy,
    resolved_mode: record.isolationPolicy === 'direct' ? 'direct' : 'staging',
  }
}

// Older workspaces have no stored binding yet; project a virtual default directory without creating files.
function defaultDirectoryView(record: WorkspaceRecord): WorkspaceDirectory {
  return {
    directory_id: `default:${record.id}`,
    display_name: record.name,
    kind: 'default',
    trust: 'untrusted',
    isolation_policy: 'parallel',
    resolved_mode: 'direct',
  }
}

function view(record: WorkspaceRecord, directory?: WorkspaceDirectory): Workspace {
  return {
    workspace_id: record.id, name: record.name, is_default: record.isDefault,
    revision: record.revision, updated_at: new Date(record.updatedAt).toISOString(),
    directory: directory ?? defaultDirectoryView(record),
  }
}

export function createWorkspaceOperations({ transaction, clock, newId, hash, deviceId }: WorkspaceDependencies) {
  const currentDevice = deviceId ?? (() => LOCAL_DEVICE_ID)
  function forMember<Result>(
    session: LocalSession, run: (context: LocalTransaction, actorId: string, role: LocalRole) =>
      Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ): Result {
    return transaction<Result>(context => {
      const actor = requireLocalActor(context.identity.account(), session, 'workbench.use')
      return run(context, actor.actorId, actor.activeRole)
    })
  }

  function getOwned(workspaces: LocalTransaction['workspaces'], actorId: string, id: string) {
    const workspace = workspaces.findOwned(actorId, id)
    if (!workspace) throw new PlatformError('RESOURCE_NOT_FOUND')
    return workspace
  }

  function viewOwned(workspaces: LocalTransaction['workspaces'], actorId: string, record: WorkspaceRecord): Workspace {
    const directory = workspaces.findDirectory(actorId, record.id, currentDevice())
    return view(record, directory ? directoryView(directory) : undefined)
  }

  return {
    listWorkspaces(session: LocalSession, input: OperationInput<typeof listWorkspacesOperation>) {
      return forMember(session, ({ workspaces }, actorId) => {
        const after = input.cursor ? workspaces.findOwned(actorId, input.cursor) : undefined
        if (input.cursor && !after) throw new PlatformError('INVALID_CURSOR')
        const limit = input.limit ?? 30
        const records = workspaces.listOwned(actorId, after, limit + 1)
        const page = records.slice(0, limit)
        return {
          items: page.map(record => ({
            ...viewOwned(workspaces, actorId, record),
            task_count: record.taskCount, delivered_count: record.deliveredCount,
          })),
          next_cursor: records.length > limit ? page.at(-1)!.id : null,
        }
      })
    },
    createWorkspace(session: LocalSession, input: OperationInput<typeof createWorkspaceOperation>, metadata: CommandMetadata) {
      const parsed = createWorkspaceOperation.input.parse(input)
      // Directory binding and default-directory initialization arrive with the workspace-directory use cases.
      if (parsed.directory) throw new PlatformError('CAPABILITY_REQUIRED')
      return forMember(session, ({ workspaces, requests }, actorId, role) => acceptCommand(requests, {
        actorId, role, operation: createWorkspaceOperation.name, idempotencyKey: metadata.idempotency_key,
        requestHash: hash(JSON.stringify([parsed.name])),
      }, clock, newId, id => viewOwned(workspaces, actorId, getOwned(workspaces, actorId, id)), now => {
        const workspace = workspaces.add({ id: newId(), ownerId: actorId, name: parsed.name, createdAt: now })
        return { resourceId: workspace.id, result: viewOwned(workspaces, actorId, workspace) }
      }))
    },
    renameWorkspace(session: LocalSession, input: OperationInput<typeof renameWorkspaceOperation>, metadata: CommandMetadata) {
      const { workspace_id, name, expected_revision } = renameWorkspaceOperation.input.parse(input)
      return forMember(session, ({ workspaces, requests }, actorId, role) => {
        getOwned(workspaces, actorId, workspace_id)
        return acceptCommand(requests, {
          actorId, role, operation: renameWorkspaceOperation.name, idempotencyKey: metadata.idempotency_key,
          requestHash: hash(JSON.stringify([workspace_id, expected_revision, name])),
        }, clock, newId, id => viewOwned(workspaces, actorId, getOwned(workspaces, actorId, id)), now => {
          const workspace = workspaces.rename(actorId, workspace_id, expected_revision, name, now)
          if (!workspace) throw new PlatformError('REVISION_CONFLICT')
          return { resourceId: workspace.id, result: viewOwned(workspaces, actorId, workspace) }
        })
      })
    },
    lookupRequest(session: LocalSession, input: OperationInput<typeof lookupRequestOperation>): OperationOutput<typeof lookupRequestOperation> {
      return forMember(session, ({ requests, workspaces }, actorId) => {
        const { operation, idempotency_key } = input
        if (operation !== createWorkspaceOperation.name && operation !== renameWorkspaceOperation.name &&
          operation !== uploadInputsOperation.name) {
          throw new PlatformError('CAPABILITY_REQUIRED')
        }
        const request = requests.find(actorId, operation, idempotency_key)
        if (!request || !workspaces.findOwned(actorId, request.resourceId)) return { status: 'not_found' } as const
        return { status: 'found', resource: { operation, workspace_id: request.resourceId } } as const
      })
    },
  }
}
