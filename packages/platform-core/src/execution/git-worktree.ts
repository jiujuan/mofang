// Host Git workspace port and pure worktree rules: repository eligibility probing, restricted
// worktree lifecycle and the refs/mofang task reference naming. platform-core only declares the
// contract; the Node host adapter (packages/storage/src/files) performs the actual Git I/O.

// Deterministic reasons recorded when a bound directory cannot host a Git worktree task copy;
// the provider falls back to staging and keeps the copy mode honest for the rest of the flow.
export type WorktreeUnavailableReason =
  | 'git_unavailable'
  | 'not_repository_root'
  | 'no_commits'
  | 'repository_dirty'
  | 'filters_unconstrained'
  | 'worktree_creation_failed'

export type WorktreeProbeStatus = 'eligible' | 'ineligible'

export interface GitWorktreeProbe {
  status: WorktreeProbeStatus
  /** Current HEAD commit of the repository; null when the probe failed before reading it. */
  headCommit: string | null
  /** Present only when status is 'ineligible'; staging is used and the reason recorded. */
  reason: WorktreeUnavailableReason | null
}

export interface WorktreeDiffEntry {
  path: string
  operation: 'added' | 'modified' | 'deleted'
}

export interface CreateWorktreeInput {
  /** The bound directory; must be the repository root of an existing repository. */
  repositoryRoot: string
  /** Platform-managed destination for the linked worktree working files. */
  worktreePath: string
}

export interface SnapshotWorktreeInput {
  worktreePath: string
  message: string
}

export interface WorktreeDiffInput {
  worktreePath: string
  baselineCommit: string
  sealCommit: string
}

export interface ReadWorktreeBlobInput {
  worktreePath: string
  commit: string
  path: string
}

export interface RecordTurnRefsInput {
  worktreePath: string
  taskId: string
  turnNo: number
  executionId: string
  commit: string
}

export interface ResetWorktreeInput {
  worktreePath: string
  commit: string
}

export interface RemoveWorktreeInput {
  repositoryRoot: string | null
  worktreePath: string
}

export interface DeleteTaskRefsInput {
  repositoryRoot: string | null
  taskId: string
}

// Trusted host port for restricted Git operations. Implementations must keep repository
// management data and worktree metadata out of reach of engine processes and must refuse to
// run project hooks or external filters they cannot constrain.
export interface GitWorkspaceHost {
  probeRepository(root: string): GitWorktreeProbe
  /** Creates a detached linked worktree fixed at the repository HEAD commit. */
  createDetachedWorktree(input: CreateWorktreeInput): { commit: string }
  /** Commits tracked, untracked and modified working files; returns HEAD when already clean. */
  snapshotWorkingTree(input: SnapshotWorktreeInput): { commit: string }
  /** Path-level diff between two commits reachable from the worktree. */
  diffCommits(input: WorktreeDiffInput): WorktreeDiffEntry[]
  /** Blob content stored in the given commit, or null when the path is absent there. */
  readBlob(input: ReadWorktreeBlobInput): Uint8Array | null
  /** Updates refs/mofang/tasks/<taskId>/current and turn-<n>-<executionId> to the seal commit. */
  recordTurnRefs(input: RecordTurnRefsInput): void
  /** Resets the working tree and HEAD to the baseline commit and removes untracked files. */
  resetWorktree(input: ResetWorktreeInput): void
  /** Removes the linked worktree and prunes stale administrative data. */
  removeWorktree(input: RemoveWorktreeInput): void
  /** Deletes refs/mofang/tasks/<taskId>/** from the repository. */
  deleteTaskRefs(input: DeleteTaskRefsInput): void
}

const commitShaPattern = /^[0-9a-f]{40}$/
const refSegmentPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export function isCommitSha(value: unknown): value is string {
  return typeof value === 'string' && commitShaPattern.test(value)
}

// Task identifiers and execution identifiers are platform-generated; turn numbers are integers.
// Keeping the validation next to the naming rules keeps malformed identifiers out of Git refs.
function assertRefSegment(value: string, label: string) {
  if (!refSegmentPattern.test(value)) throw new Error('invalid_worktree_ref_segment:' + label)
}

export const worktreeRefNamespace = 'refs/mofang/tasks'

export function taskRefNamespace(taskId: string): string {
  assertRefSegment(taskId, 'taskId')
  return `${worktreeRefNamespace}/${taskId}`
}

export function worktreeCurrentRef(taskId: string): string {
  return `${taskRefNamespace(taskId)}/current`
}

export function worktreeTurnRef(taskId: string, turnNo: number, executionId: string): string {
  assertRefSegment(executionId, 'executionId')
  if (!Number.isInteger(turnNo) || turnNo <= 0) throw new Error('invalid_worktree_ref_segment:turnNo')
  return `${taskRefNamespace(taskId)}/turn-${turnNo}-${executionId}`
}

// Host-side marker records for task copies carry the copy layout; worktree copies add the fixed
// commit and the repository root needed for later worktree removal and reference cleanup. The
// record shape and parsing live with the file layout in the storage adapter.
