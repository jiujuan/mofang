import { z } from 'zod/v4'
import { idSchema, revisionSchema, timestampSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { commandRequestSchema } from './operation.js'
import type { Operation } from './operation.js'
import { pageInputFields, pageSchema } from './pagination.js'

export const workspaceNameSchema = z.string().trim().min(1).max(64)
export const workspaceSchema = z.object({
  workspace_id: idSchema,
  name: workspaceNameSchema,
  revision: revisionSchema,
  is_default: z.boolean(),
  updated_at: timestampSchema,
})

export const listWorkspacesOperation = {
  name: 'workspaces.list', kind: 'query', idempotency: 'none',
  input: z.strictObject(pageInputFields),
  output: pageSchema(workspaceSchema.extend({
    task_count: z.int().nonnegative(),
    delivered_count: z.int().nonnegative(),
  })),
  error: apiErrorSchema,
} as const satisfies Operation

export const createWorkspaceOperation = {
  name: 'workspaces.create', kind: 'command', idempotency: 'required',
  input: z.strictObject({ name: workspaceNameSchema }),
  output: workspaceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const renameWorkspaceOperation = {
  name: 'workspaces.rename', kind: 'command', idempotency: 'required',
  input: createWorkspaceOperation.input.extend({ workspace_id: idSchema, expected_revision: revisionSchema }),
  output: workspaceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const createWorkspaceRequestSchema = commandRequestSchema(createWorkspaceOperation)
export const renameWorkspaceRequestSchema = commandRequestSchema(renameWorkspaceOperation)
export type Workspace = z.output<typeof workspaceSchema>
