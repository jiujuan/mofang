// Workspace repository port: logical workspaces, input refs, directory bindings, grants and changesets.
export const LOCAL_DEVICE_ID = 'local'

export interface DefaultWorkspace {
  id: string
  ownerId: string
  name: string
  createdAt: number
}

export interface WorkspaceRecord extends DefaultWorkspace {
  isDefault: boolean
  revision: number
  updatedAt: number
}

export interface WorkspaceCounts {
  taskCount: number
  deliveredCount: number
}

export interface InputRefRecord {
  id: string
  workspaceId: string
  ownerId: string
  version: number
  name: string
  objectRef: string
  mediaType: string
  sizeBytes: number
  sha256: string
  createdAt: number
  expiresAt: number
  purgedAt: number | null
}

export interface WorkspaceDirectoryRecord {
  id: string
  workspaceId: string
  ownerId: string
  deviceId: string
  kind: 'default' | 'selected'
  canonicalPath: string
  displayName: string
  fingerprint: string
  trustState: 'trusted' | 'untrusted' | 'missing' | 'unavailable'
  isolationPolicy: 'parallel' | 'serial' | 'direct'
  revision: number
  createdAt: number
  updatedAt: number
}

export interface DirectoryGrantRecord {
  tokenHash: string
  ownerId: string
  deviceId: string
  canonicalPath: string
  displayName: string
  expiresAt: number
  consumedAt: number | null
  createdAt: number
}

export interface TaskWorkspaceRecord {
  taskId: string
  workspaceDirId: string
  mode: 'direct' | 'worktree' | 'staging' | null
  workRoot: string | null
  baseRef: string | null
  status: 'pending' | 'provisioning' | 'ready' | 'failed' | 'cleaned'
  errorCode: string | null
  createdAt: number
  updatedAt: number
  cleanedAt: number | null
}

export interface WorkspaceChangesetRecord {
  id: string
  executionId: string
  taskId: string
  turnId: string
  status: 'pending' | 'conflicted' | 'applying' | 'recovery_required' | 'applied' | 'discarded' | 'superseded' | 'expired' | 'failed'
  summaryJson: string
  conflictsJson: string | null
  revision: number
  appliedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface WorkspaceDirectoryPatch {
  kind?: 'default' | 'selected'
  canonicalPath?: string
  displayName?: string
  fingerprint?: string
  trustState?: WorkspaceDirectoryRecord['trustState']
  isolationPolicy?: WorkspaceDirectoryRecord['isolationPolicy']
  updatedAt: number
}

export interface WorkspaceChangesetPatch {
  status?: WorkspaceChangesetRecord['status']
  summaryJson?: string
  conflictsJson?: string | null
  appliedAt?: number | null
  updatedAt: number
}

export interface WorkspacesRepo {
  findDefault(ownerId: string): DefaultWorkspace | undefined
  addDefault(workspace: DefaultWorkspace): void
  findOwned(ownerId: string, id: string): WorkspaceRecord | undefined
  listOwned(ownerId: string, after: WorkspaceRecord | undefined, limit: number): (WorkspaceRecord & WorkspaceCounts)[]
  add(workspace: DefaultWorkspace): WorkspaceRecord
  rename(ownerId: string, id: string, expectedRevision: number, name: string, now: number): WorkspaceRecord | undefined
  findInputRef(id: string): InputRefRecord | undefined
  insertInputRef(record: InputRefRecord): void
  listActiveInputRefs(ownerId: string, workspaceId: string, now: number): { id: string; name: string }[]
  listExpiredUnreferencedInputs(now: number, limit: number): InputRefRecord[]
  markInputPurged(id: string, now: number): void
  findDirectory(ownerId: string, workspaceId: string, deviceId: string): WorkspaceDirectoryRecord | undefined
  findDirectoryById(ownerId: string, id: string): WorkspaceDirectoryRecord | undefined
  listDirectoriesByPath(deviceId: string, canonicalPath: string): WorkspaceDirectoryRecord[]
  addDirectory(record: WorkspaceDirectoryRecord): WorkspaceDirectoryRecord
  updateDirectory(ownerId: string, workspaceId: string, deviceId: string, expectedRevision: number,
    patch: WorkspaceDirectoryPatch): WorkspaceDirectoryRecord | undefined
  findGrant(tokenHash: string): DirectoryGrantRecord | undefined
  addGrant(record: DirectoryGrantRecord): void
  consumeGrant(tokenHash: string, now: number): boolean
  findTaskWorkspace(taskId: string): TaskWorkspaceRecord | undefined
  addTaskWorkspace(record: TaskWorkspaceRecord): void
  updateTaskWorkspace(taskId: string, patch: Partial<Omit<TaskWorkspaceRecord, 'taskId' | 'createdAt'>>): TaskWorkspaceRecord | undefined
  findChangesetByExecution(executionId: string): WorkspaceChangesetRecord | undefined
  findChangeset(id: string): WorkspaceChangesetRecord | undefined
  addChangeset(record: WorkspaceChangesetRecord): void
  updateChangeset(id: string, expectedRevision: number, patch: WorkspaceChangesetPatch): WorkspaceChangesetRecord | undefined
}
