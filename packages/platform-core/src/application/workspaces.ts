import {
  createWorkspaceOperation, renameWorkspaceOperation, uploadInputsOperation,
  type CommandMetadata, type listWorkspacesOperation, type lookupRequestOperation, type OperationInput,
  type OperationOutput, type Workspace,
} from '@mofang/contracts/public'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import type { LocalRole } from '../identity/identity-repo.js'
import type { LocalTransaction, RunTransaction } from '../dependencies.js'
import type { WorkspaceRecord } from '../workspaces/workspaces-repo.js'
import { acceptCommand } from './accept-command.js'
import { PlatformError } from './platform-error.js'

export interface WorkspaceDependencies {
  transaction: RunTransaction
  clock(): number
  newId(): string
  hash(content: string): string
}

function view(record: WorkspaceRecord): Workspace {
  return {
    workspace_id: record.id, name: record.name, is_default: record.isDefault,
    revision: record.revision, updated_at: new Date(record.updatedAt).toISOString(),
  }
}

export function createWorkspaceOperations({ transaction, clock, newId, hash }: WorkspaceDependencies) {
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

  return {
    listWorkspaces(session: LocalSession, input: OperationInput<typeof listWorkspacesOperation>) {
      return forMember(session, ({ workspaces }, actorId) => {
        const after = input.cursor ? workspaces.findOwned(actorId, input.cursor) : undefined
        if (input.cursor && !after) throw new PlatformError('INVALID_CURSOR')
        const limit = input.limit ?? 30
        const records = workspaces.listOwned(actorId, after, limit + 1)
        const page = records.slice(0, limit)
        return {
          items: page.map(record => ({ ...view(record), task_count: record.taskCount, delivered_count: record.deliveredCount })),
          next_cursor: records.length > limit ? page.at(-1)!.id : null,
        }
      })
    },
    createWorkspace(session: LocalSession, input: OperationInput<typeof createWorkspaceOperation>, metadata: CommandMetadata) {
      const parsed = createWorkspaceOperation.input.parse(input)
      return forMember(session, ({ workspaces, requests }, actorId, role) => acceptCommand(requests, {
        actorId, role, operation: createWorkspaceOperation.name, idempotencyKey: metadata.idempotency_key,
        requestHash: hash(JSON.stringify([parsed.name])),
      }, clock, newId, id => view(getOwned(workspaces, actorId, id)), now => {
        const workspace = workspaces.add({ id: newId(), ownerId: actorId, name: parsed.name, createdAt: now })
        return { resourceId: workspace.id, result: view(workspace) }
      }))
    },
    renameWorkspace(session: LocalSession, input: OperationInput<typeof renameWorkspaceOperation>, metadata: CommandMetadata) {
      const { workspace_id, name, expected_revision } = renameWorkspaceOperation.input.parse(input)
      return forMember(session, ({ workspaces, requests }, actorId, role) => {
        getOwned(workspaces, actorId, workspace_id)
        return acceptCommand(requests, {
          actorId, role, operation: renameWorkspaceOperation.name, idempotencyKey: metadata.idempotency_key,
          requestHash: hash(JSON.stringify([workspace_id, expected_revision, name])),
        }, clock, newId, id => view(getOwned(workspaces, actorId, id)), now => {
          const workspace = workspaces.rename(actorId, workspace_id, expected_revision, name, now)
          if (!workspace) throw new PlatformError('REVISION_CONFLICT')
          return { resourceId: workspace.id, result: view(workspace) }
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
