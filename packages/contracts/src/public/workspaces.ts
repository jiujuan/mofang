import { z } from 'zod/v4'
import { idSchema, revisionSchema, sha256Schema, timestampSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { commandRequestSchema } from './operation.js'
import type { Operation } from './operation.js'
import { pageInputFields, pageSchema } from './pagination.js'

export const workspaceNameSchema = z.string().trim().min(1).max(64)
const workspaceNameInput = z.string().refine(name => !/\p{Cc}/u.test(name)).pipe(workspaceNameSchema)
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
  input: z.strictObject({ name: workspaceNameInput }),
  output: workspaceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const renameWorkspaceOperation = {
  name: 'workspaces.rename', kind: 'command', idempotency: 'required',
  input: createWorkspaceOperation.input.extend({ workspace_id: idSchema, expected_revision: revisionSchema }),
  output: workspaceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const inputRefSchema = z.strictObject({
  input_id: idSchema,
  workspace_id: idSchema,
  version: z.int().positive().max(1_000_000),
  name: z.string().trim().min(1).max(255),
  media_type: z.string().trim().min(1).max(127),
  size_bytes: z.int().nonnegative().max(1_000_000_000),
  sha256: sha256Schema,
  expires_at: timestampSchema,
})

export const inputRefListSchema = z.array(inputRefSchema).max(32)

export const inputUploadFileSchema = z.strictObject({
  name: z.string().min(1).max(512),
  content_base64: z.string().max(2_000_000),
})

export const uploadInputsOperation = {
  name: 'inputs.upload', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    workspace_id: idSchema,
    files: z.array(inputUploadFileSchema).min(1).max(32),
  }),
  output: z.strictObject({ input_refs: z.array(inputRefSchema).min(1).max(32) }),
  error: apiErrorSchema,
} as const satisfies Operation

export const createWorkspaceRequestSchema = commandRequestSchema(createWorkspaceOperation)
export const renameWorkspaceRequestSchema = commandRequestSchema(renameWorkspaceOperation)
export type Workspace = z.output<typeof workspaceSchema>
export type InputRef = z.output<typeof inputRefSchema>
export type UploadInputsInput = z.output<typeof uploadInputsOperation.input>
export type UploadInputsResult = z.output<typeof uploadInputsOperation.output>
