// Workspace changeset repository port: per-turn changesets sealed for review before write-back.
export interface WorkspaceChangesetRecord {
  id: string
  executionId: string
  taskId: string
  turnId: string
  predecessorId: string | null
  manifestRef: string | null
  manifestDigest: string | null
  baselineRef: string | null
  directoryVersionId: string | null
  trustRevision: number | null
  status: 'pending' | 'conflicted' | 'applying' | 'recovery_required' | 'applied' | 'discarded' | 'superseded' | 'expired' | 'failed'
  summaryJson: string
  conflictsJson: string | null
  reasonCode: string | null
  revision: number
  appliedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface WorkspaceChangesetPatch {
  status?: WorkspaceChangesetRecord['status']
  conflictsJson?: string | null
  reasonCode?: string | null
  appliedAt?: number | null
  updatedAt: number
}

export interface WorkspaceChangesRepo {
  findByExecution(executionId: string): WorkspaceChangesetRecord | undefined
  find(id: string): WorkspaceChangesetRecord | undefined
  listByTask(taskId: string): WorkspaceChangesetRecord[]
  add(record: WorkspaceChangesetRecord): void
  update(id: string, expectedRevision: number, patch: WorkspaceChangesetPatch): WorkspaceChangesetRecord | undefined
}
