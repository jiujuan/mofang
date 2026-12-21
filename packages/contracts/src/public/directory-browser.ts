// Public local-web directory browsing contracts. Handles are opaque, short-lived and path-free.
import { z } from 'zod/v4'
import { idSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import type { Operation } from './operation.js'
import { directoryGrantPurposeSchema, directoryGrantViewSchema } from './workspaces.js'

export const directoryHandleViewSchema = z.strictObject({
  handle_id: idSchema,
  display_name: z.string().trim().min(1).max(255),
  selectable: z.boolean(),
})

export const directoryBrowseResultSchema = z.strictObject({
  current: directoryHandleViewSchema.nullable(),
  parent_handle_id: idSchema.nullable(),
  entries: z.array(directoryHandleViewSchema).max(256),
})

export const browseDirectoriesOperation = {
  name: 'directories.browse', kind: 'query', idempotency: 'none',
  input: z.strictObject({ handle_id: idSchema.optional() }),
  output: directoryBrowseResultSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const selectDirectoryOperation = {
  name: 'directories.select', kind: 'command', idempotency: 'none',
  input: z.strictObject({
    handle_id: idSchema,
    purpose: directoryGrantPurposeSchema,
    workspace_id: idSchema.optional(),
  }).refine(input => input.purpose === 'bind' ? input.workspace_id !== undefined : input.workspace_id === undefined, {
    message: 'workspace_scope_mismatch', path: ['workspace_id'],
  }),
  output: directoryGrantViewSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const browseDirectoriesHttp = {
  operation: browseDirectoriesOperation,
  method: 'GET',
  path: '/api/v1/directories',
  query: browseDirectoriesOperation.input,
  successStatus: 200,
} as const

export const selectDirectoryHeadersSchema = z.object({ 'x-request-id': idSchema.optional() })

export const selectDirectoryHttp = {
  operation: selectDirectoryOperation,
  method: 'POST',
  path: '/api/v1/directories/select',
  headers: selectDirectoryHeadersSchema,
  successStatus: 200,
} as const

export type DirectoryHandleView = z.output<typeof directoryHandleViewSchema>
export type DirectoryBrowseResult = z.output<typeof directoryBrowseResultSchema>
