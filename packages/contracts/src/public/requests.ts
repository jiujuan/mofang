import { z } from 'zod/v4'
import { idSchema, textSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { commandMetadataSchema } from './operation.js'
import type { Operation } from './operation.js'
import { cancelTaskOperation, continueTaskOperation, retryTaskOperation, submitTaskOperation } from './tasks.js'
import {
  archiveWorkspaceOperation, bindDirectoryOperation, closeWorkspaceChangesRecoveryOperation, createWorkspaceOperation,
  renameWorkspaceOperation, resolveWorkspaceChangesOperation, restoreWorkspaceOperation, setIsolationPolicyOperation,
  trustDirectoryOperation, uploadInputsOperation, workspaceChangesetStatusSchema,
} from './workspaces.js'
import { retryDeliveryOperation } from './deliveries.js'

const directoryWorkspaceOperations = [
  bindDirectoryOperation.name, trustDirectoryOperation.name, setIsolationPolicyOperation.name,
] as const
const changesetOperations = [resolveWorkspaceChangesOperation.name, closeWorkspaceChangesRecoveryOperation.name] as const

const lookupOperationSchema = z.enum([
  createWorkspaceOperation.name, renameWorkspaceOperation.name, archiveWorkspaceOperation.name,
  restoreWorkspaceOperation.name, uploadInputsOperation.name,
  ...directoryWorkspaceOperations, ...changesetOperations,
  submitTaskOperation.name, cancelTaskOperation.name, continueTaskOperation.name, retryTaskOperation.name,
  retryDeliveryOperation.name,
])
const requestResourceSchema = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal([
      createWorkspaceOperation.name, renameWorkspaceOperation.name, archiveWorkspaceOperation.name,
      restoreWorkspaceOperation.name, uploadInputsOperation.name, ...directoryWorkspaceOperations,
    ]),
    workspace_id: idSchema,
  }),
  z.object({
    operation: z.literal([submitTaskOperation.name, cancelTaskOperation.name]),
    task_id: idSchema,
  }),
  z.object({
    operation: z.literal([continueTaskOperation.name, retryTaskOperation.name]),
    task_id: idSchema,
    turn_id: idSchema,
    execution_id: idSchema,
  }),
  z.object({
    operation: z.literal([...changesetOperations]),
    changeset_id: idSchema,
    task_id: idSchema,
    status: workspaceChangesetStatusSchema,
    operation_id: idSchema.optional(),
  }),
  z.object({
    operation: z.literal(retryDeliveryOperation.name),
    task_id: idSchema, execution_id: idSchema, item_id: idSchema, attempt_id: idSchema, status: textSchema,
  }),
])

export const lookupRequestOperation = {
  name: 'requests.lookup', kind: 'query', idempotency: 'none',
  input: commandMetadataSchema.pick({ idempotency_key: true }).extend({
    operation: lookupOperationSchema,
    // Changeset commands are keyed by resource id instead of workspace/task ids.
    changeset_id: idSchema.optional(),
  }),
  output: z.discriminatedUnion('status', [
    z.object({ status: z.literal('not_found') }),
    z.object({ status: z.literal('found'), resource: requestResourceSchema }),
  ]),
  error: apiErrorSchema,
} as const satisfies Operation
