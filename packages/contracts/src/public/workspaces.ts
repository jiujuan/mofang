// Public workspace, directory-binding and workspace-changeset contracts shared across transports.
import { z } from 'zod/v4'
import { idSchema, revisionSchema, sha256Schema, timestampSchema } from '../shared/fields.js'
import { apiErrorSchema } from './errors.js'
import { commandRequestSchema } from './operation.js'
import type { Operation } from './operation.js'
import { pageInputFields, pageSchema } from './pagination.js'

export const workspaceNameSchema = z.string().trim().min(1).max(64)
const workspaceNameInput = z.string().refine(name => !/\p{Cc}/u.test(name)).pipe(workspaceNameSchema)
const directoryDisplayNameSchema = z.string().refine(name => !/\p{Cc}/u.test(name)).pipe(z.string().trim().min(1).max(255))

export const workspaceDirectoryKindSchema = z.enum(['default', 'selected'])
export const workspaceDirectoryTrustSchema = z.enum(['trusted', 'untrusted', 'missing', 'unavailable'])
export const workspaceIsolationPolicySchema = z.enum(['parallel', 'serial'])
export const workspaceResolvedModeSchema = z.enum(['worktree', 'staging'])
export const workspaceTrustDecisionSchema = z.enum(['trusted', 'rejected', 'revoked'])

// Public directory view carries only approved identifiers and display metadata; host paths stay local.
export const workspaceDirectorySchema = z.strictObject({
  directory_id: idSchema,
  display_name: directoryDisplayNameSchema,
  kind: workspaceDirectoryKindSchema,
  trust: workspaceDirectoryTrustSchema,
  isolation_policy: workspaceIsolationPolicySchema,
  resolved_mode: workspaceResolvedModeSchema,
  revision: revisionSchema,
})

export const directoryGrantPurposeSchema = z.enum(['create', 'bind'])

// Host capability input: create selections carry no workspace, bind selections must name their target.
export const chooseDirectoryInputSchema = z.strictObject({
  purpose: directoryGrantPurposeSchema,
  workspace_id: idSchema.optional(),
}).refine(input => input.purpose === 'bind' ? input.workspace_id !== undefined : input.workspace_id === undefined, {
  message: 'workspace_scope_mismatch', path: ['workspace_id'],
})

// Host-issued one-time directory selection credential view; the opaque grant id never contains a host path.
export const directoryGrantViewSchema = z.strictObject({
  grant_id: idSchema,
  display_name: directoryDisplayNameSchema,
  expires_at: timestampSchema,
})

export const workspaceSchema = z.object({
  workspace_id: idSchema,
  name: workspaceNameSchema,
  revision: revisionSchema,
  is_default: z.boolean(),
  updated_at: timestampSchema,
  // Absent on pre-archive projections; new responses always carry null (active) or the archive time.
  archived_at: timestampSchema.nullable().optional(),
  directory: workspaceDirectorySchema.optional(),
})

export const workspaceDirectorySelectionSchema = z.union([
  z.strictObject({ mode: z.literal('default') }),
  z.strictObject({ grant_id: idSchema }),
])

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
  input: z.strictObject({
    name: workspaceNameInput,
    directory: workspaceDirectorySelectionSchema.optional(),
  }),
  output: workspaceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

// Rename keeps the original strict field set; directory selection is intentionally rejected here.
export const renameWorkspaceOperation = {
  name: 'workspaces.rename', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    workspace_id: idSchema,
    expected_revision: revisionSchema,
    name: workspaceNameInput,
  }),
  output: workspaceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

// Archive and restore are owner-scoped commands guarded by the workspace revision.
export const archiveWorkspaceOperation = {
  name: 'workspaces.archive', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    workspace_id: idSchema,
    expected_revision: revisionSchema,
  }),
  output: workspaceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const restoreWorkspaceOperation = {
  name: 'workspaces.restore', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    workspace_id: idSchema,
    expected_revision: revisionSchema,
  }),
  output: workspaceSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const workspaceDirectoryStateSchema = z.strictObject({
  workspace_id: idSchema,
  revision: revisionSchema,
  directory: workspaceDirectorySchema,
})

export const workspaceDirectoryOccupantSchema = z.strictObject({
  workspace_id: idSchema,
  name: workspaceNameSchema,
})

export const workspaceDirectoryStatusSchema = z.strictObject({
  workspace_id: idSchema,
  pending_binding: z.boolean(),
  directory: workspaceDirectorySchema.optional(),
  occupied_workspaces: z.array(workspaceDirectoryOccupantSchema).max(16),
})

// First bind uses revision 0 for a workspace that has no binding yet; later rebinds pass the current revision.
const bindRevisionSchema = z.int().nonnegative()

export const bindDirectoryOperation = {
  name: 'workspaces.bindDirectory', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    workspace_id: idSchema,
    expected_revision: bindRevisionSchema,
    grant_id: idSchema,
  }),
  output: workspaceDirectoryStateSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const trustDirectoryOperation = {
  name: 'workspaces.trustDirectory', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    workspace_id: idSchema,
    directory_id: idSchema.optional(),
    expected_revision: revisionSchema,
    decision: workspaceTrustDecisionSchema,
  }),
  output: workspaceDirectoryStateSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const setIsolationPolicyOperation = {
  name: 'workspaces.setIsolationPolicy', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    workspace_id: idSchema,
    expected_revision: revisionSchema,
    isolation_policy: workspaceIsolationPolicySchema,
  }),
  output: workspaceDirectoryStateSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const directoryStatusOperation = {
  name: 'workspaces.directoryStatus', kind: 'query', idempotency: 'none',
  input: z.strictObject({ workspace_id: idSchema }),
  output: workspaceDirectoryStatusSchema,
  error: apiErrorSchema,
} as const satisfies Operation

// Relative paths only: absolute host paths, traversal segments and Windows separators are rejected.
export const workspaceRelativePathSchema = z.string().trim().min(1).max(1024).refine(path =>
  !path.includes('\\') && !path.includes(':') && !path.startsWith('/') && !/\p{Cc}/u.test(path) &&
  path.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..'),
'relative_path')

export const workspaceChangeSummarySchema = z.strictObject({
  added: z.int().nonnegative(),
  modified: z.int().nonnegative(),
  deleted: z.int().nonnegative(),
  total: z.int().nonnegative(),
}).refine(summary => summary.total === summary.added + summary.modified + summary.deleted, {
  message: 'summary_total_mismatch', path: ['total'],
})

export const workspaceChangeConflictSchema = z.strictObject({
  path: workspaceRelativePathSchema,
  kind: z.enum(['modified', 'deleted', 'type_changed', 'case_collision']),
})

export const workspaceChangeConflictChoiceSchema = z.enum(['overwrite', 'keep_both', 'skip'])

export const workspaceChangeConflictResolutionSchema = z.strictObject({
  path: workspaceRelativePathSchema,
  choice: workspaceChangeConflictChoiceSchema,
})

export const workspaceChangesetStatusSchema = z.enum([
  'pending', 'conflicted', 'applying', 'recovery_required', 'applied', 'discarded', 'superseded', 'expired', 'failed',
])

export const workspaceChangesSchema = z.strictObject({
  changeset_id: idSchema,
  execution_id: idSchema,
  task_id: idSchema,
  turn_id: idSchema,
  status: workspaceChangesetStatusSchema,
  revision: revisionSchema,
  summary: workspaceChangeSummarySchema,
  conflicts: z.array(workspaceChangeConflictSchema).max(512),
  // Present once a confirmed write-back operation exists, so the UI can follow a lost reply across reloads.
  operation_id: idSchema.optional(),
  can_apply: z.boolean(),
  allowed_actions: z.array(z.enum(['apply', 'discard'])).max(2)
    .refine(actions => new Set(actions).size === actions.length, { message: 'duplicate_action', path: [] }),
})

export const workspaceChangesResolutionSchema = workspaceChangesSchema.extend({
  operation_id: idSchema.optional(),
})

export const workspaceChangesResultSchema = z.strictObject({
  execution_id: idSchema,
  changeset: workspaceChangesSchema.nullable(),
})

export const workspaceChangePreviewItemSchema = z.strictObject({
  path: workspaceRelativePathSchema,
  action: z.enum(['create', 'overwrite', 'delete', 'keep_both', 'skip']),
  target_path: workspaceRelativePathSchema.optional(),
})

export const workspaceChangePreviewSchema = z.strictObject({
  changeset_id: idSchema,
  execution_id: idSchema,
  revision: revisionSchema,
  preview_digest: sha256Schema,
  items: z.array(workspaceChangePreviewItemSchema).max(2048),
  conflicts: z.array(workspaceChangeConflictSchema).max(512),
})

const conflictsField = z.array(workspaceChangeConflictResolutionSchema).max(512)
  .refine(items => new Set(items.map(item => item.path)).size === items.length, {
    message: 'duplicate_conflict_path', path: [],
  })

export const workspaceChangesOperation = {
  name: 'executions.workspaceChanges', kind: 'query', idempotency: 'none',
  input: z.strictObject({ execution_id: idSchema }),
  output: workspaceChangesResultSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const previewWorkspaceChangesOperation = {
  name: 'executions.previewWorkspaceChanges', kind: 'query', idempotency: 'none',
  input: z.strictObject({
    changeset_id: idSchema,
    expected_revision: revisionSchema,
    conflicts: conflictsField.optional(),
  }),
  output: workspaceChangePreviewSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const resolveWorkspaceChangesOperation = {
  name: 'executions.resolveWorkspaceChanges', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    changeset_id: idSchema,
    expected_revision: revisionSchema,
    resolution: z.enum(['apply', 'discard']),
    preview_digest: sha256Schema.optional(),
    conflicts: conflictsField.optional(),
  }),
  output: workspaceChangesResolutionSchema,
  error: apiErrorSchema,
} as const satisfies Operation

export const closeWorkspaceChangesRecoveryOperation = {
  name: 'executions.closeWorkspaceChangesRecovery', kind: 'command', idempotency: 'required',
  input: z.strictObject({
    changeset_id: idSchema,
    operation_id: idSchema,
    expected_revision: revisionSchema,
  }),
  output: workspaceChangesResolutionSchema,
  error: apiErrorSchema,
} as const satisfies Operation

// Single source of truth for attachment limits: shared by the platform's validation defaults,
// the Desktop file reader and the renderer UI so all three enforce the same budget.
export const attachmentLimits = Object.freeze({
  maxCount: 4,
  maxFileBytes: 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024,
})

export const attachmentLimitsSchema = z.strictObject({
  max_count: z.int().positive(),
  max_file_bytes: z.int().positive(),
  max_total_bytes: z.int().positive(),
})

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
export const archiveWorkspaceRequestSchema = commandRequestSchema(archiveWorkspaceOperation)
export const restoreWorkspaceRequestSchema = commandRequestSchema(restoreWorkspaceOperation)
export const bindDirectoryRequestSchema = commandRequestSchema(bindDirectoryOperation)
export const trustDirectoryRequestSchema = commandRequestSchema(trustDirectoryOperation)
export const setIsolationPolicyRequestSchema = commandRequestSchema(setIsolationPolicyOperation)
export const resolveWorkspaceChangesRequestSchema = commandRequestSchema(resolveWorkspaceChangesOperation)
export const closeWorkspaceChangesRecoveryRequestSchema = commandRequestSchema(closeWorkspaceChangesRecoveryOperation)

export type Workspace = z.output<typeof workspaceSchema>
export type WorkspaceDirectory = z.output<typeof workspaceDirectorySchema>
export type WorkspaceDirectoryKind = z.output<typeof workspaceDirectoryKindSchema>
export type WorkspaceDirectoryTrust = z.output<typeof workspaceDirectoryTrustSchema>
export type WorkspaceIsolationPolicy = z.output<typeof workspaceIsolationPolicySchema>
export type WorkspaceDirectoryStatus = z.output<typeof workspaceDirectoryStatusSchema>
export type WorkspaceDirectoryState = z.output<typeof workspaceDirectoryStateSchema>
export type DirectoryGrantView = z.output<typeof directoryGrantViewSchema>
export type DirectoryChooseInput = z.output<typeof chooseDirectoryInputSchema>
export type WorkspaceChangesetStatus = z.output<typeof workspaceChangesetStatusSchema>
export type WorkspaceChanges = z.output<typeof workspaceChangesSchema>
export type WorkspaceChangesResolution = z.output<typeof workspaceChangesResolutionSchema>
export type WorkspaceChangePreview = z.output<typeof workspaceChangePreviewSchema>
export type InputRef = z.output<typeof inputRefSchema>
export type UploadInputsInput = z.output<typeof uploadInputsOperation.input>
export type UploadInputsResult = z.output<typeof uploadInputsOperation.output>
