// Execution workspace provider port: host-side task copy seeding and per-turn directory isolation.
// File-system I/O stays in host adapters; platform-core only declares the contract and error mapping.
import type { DirectoryRepo } from '../workspaces/directory-repo.js'
import type { TaskWorkspaceRepo } from '../workspaces/task-workspace-repo.js'

export type WorkspaceMode = 'staging' | 'worktree'
export type WorkspaceAccessMode = 'read_only' | 'workspace_write'

export interface WorkspaceLimits {
  maxFiles: number
  maxBytes: number
}

// Trusted host-only layout carried in the internal start plan; never exposed in public DTOs.
export interface WorkspacePlan {
  mode: WorkspaceMode
  work_root: string
  execution_root: string
  inputs_root: string
  output_root: string
  access_mode: WorkspaceAccessMode
}

export interface WorkspaceInputFile {
  name: string
  sha256: string
  sizeBytes: number
  objectRef: string
}

export interface ProvisionWorkspaceInput {
  taskId: string
  directoryVersionId: string
  sourcePath: string
  /** Requested access mode; write-capable tasks must use a copy mode that can seal changes. */
  accessMode?: WorkspaceAccessMode | undefined
}

export interface TaskWorkspaceLocation {
  taskId: string
  mode: WorkspaceMode
  workRoot: string
}

export interface PrepareTurnWorkspaceInput {
  taskId: string
  executionId: string
  turnId: string
  /** Turn number used for Git worktree turn references; staging ignores it. */
  turnNo?: number
  accessMode: WorkspaceAccessMode
  inputs: readonly WorkspaceInputFile[]
  limits?: Partial<WorkspaceLimits>
}

export interface TurnWorkspacePreparation {
  baselineRef: string
  plan: WorkspacePlan
}

export interface SealTurnWorkspaceInput {
  taskId: string
  executionId: string
  baselineRef: string
}

export interface WorkspaceChangeSummary {
  added: number
  modified: number
  deleted: number
  total: number
}

export interface SealedChangeManifest {
  manifestRef: string
  manifestDigest: string
  summary: WorkspaceChangeSummary
}

export interface RestoreTurnWorkspaceInput {
  taskId: string
  executionId: string
  baselineRef: string
}

export interface CleanupWorkspaceInput {
  taskId: string
}

export interface PruneWorkspacesInput {
  activeTaskIds: readonly string[]
  before: number
}

export interface ExecutionWorkspaceProvider {
  provision(input: ProvisionWorkspaceInput): Promise<TaskWorkspaceLocation>
  rebuild(input: ProvisionWorkspaceInput): Promise<TaskWorkspaceLocation>
  prepareTurn(input: PrepareTurnWorkspaceInput): Promise<TurnWorkspacePreparation>
  sealTurn(input: SealTurnWorkspaceInput): Promise<SealedChangeManifest>
  restoreTurn(input: RestoreTurnWorkspaceInput): Promise<void>
  cleanup(input: CleanupWorkspaceInput): Promise<void>
  pruneOrphans?(input: PruneWorkspacesInput): Promise<void>
}

export const workspaceFailureCodes = [
  'WORKSPACE_LIMIT_EXCEEDED', 'WORKSPACE_PATH_REJECTED', 'WORKSPACE_EDIT_UNSUPPORTED', 'WORKSPACE_PROVISION_FAILED',
] as const
export type WorkspaceFailureCode = typeof workspaceFailureCodes[number]

export function isWorkspaceFailureCode(value: unknown): value is WorkspaceFailureCode {
  return typeof value === 'string' && (workspaceFailureCodes as readonly string[]).includes(value)
}

// Host adapters signal failures through an error `code`; unknown failures collapse to a safe diagnostic.
export function workspaceErrorCode(error: unknown): WorkspaceFailureCode {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? (error as { code?: unknown }).code : undefined
  return isWorkspaceFailureCode(code) ? code : 'WORKSPACE_PROVISION_FAILED'
}

// Pre-dispatch binding recheck port implemented by the application layer with the directory host.
export type WorkspaceBindingCheck = (
  tx: { directories: DirectoryRepo; taskWorkspaces: TaskWorkspaceRepo },
  input: { ownerId: string; taskId: string; workspaceId: string; now: number },
) => { sourcePath: string }
