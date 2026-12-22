// Internal Desktop Host protocol for issuing one-time directory grants from a trusted native selection.
import { z } from 'zod/v4'
import { idSchema } from '../shared/fields.js'
import { apiErrorSchema } from '../public/errors.js'
import type { Operation } from '../public/operation.js'
import { directoryGrantPurposeSchema, directoryGrantViewSchema } from '../public/workspaces.js'

// Only the Desktop Main process invokes this operation; host paths never enter the renderer or public DTOs.
export const desktopIssueDirectoryGrant = {
  name: 'directories.issueGrant', kind: 'command', idempotency: 'none',
  input: z.strictObject({
    path: z.string().min(1).max(4096),
    purpose: directoryGrantPurposeSchema,
    workspace_id: idSchema.optional(),
  }).refine(input => input.purpose === 'bind' ? input.workspace_id !== undefined : input.workspace_id === undefined, {
    message: 'workspace_scope_mismatch', path: ['workspace_id'],
  }),
  output: directoryGrantViewSchema,
  error: apiErrorSchema,
} as const satisfies Operation
