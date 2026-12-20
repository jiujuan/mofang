// Persistence ports for confirmed write-back operations and their per-file evidence.
// The port holds only identifiers, digests and states; plan bodies and sealed blobs stay in trusted storage.

export type WorkspaceApplyStatus = 'queued' | 'applying' | 'recovery_required' | 'completed' | 'closed'
export type WorkspaceApplyStepStatus = 'ready' | 'writing' | 'applied' | 'skipped' | 'unknown' | 'failed'
export type WorkspaceApplyAction = 'create' | 'overwrite' | 'delete' | 'keep_both' | 'skip'

export interface WorkspaceApplyOperationRecord {
  id: string
  changesetId: string
  leaseId: string
  confirmedRevision: number
  previewDigest: string
  planRef: string
  status: WorkspaceApplyStatus
  writerId: string
  writerReleasedAt: number | null
  errorCode: string | null
  createdAt: number
  updatedAt: number
}

export interface WorkspaceApplyStepRecord {
  operationId: string
  stepNo: number
  path: string
  action: WorkspaceApplyAction
  expectedBefore: string | null
  expectedAfter: string | null
  targetPath: string | null
  actualDigest: string | null
  status: WorkspaceApplyStepStatus
  errorCode: string | null
}

export interface WorkspaceApplyOperationPatch {
  status?: WorkspaceApplyStatus
  writerReleasedAt?: number | null
  errorCode?: string | null
  updatedAt: number
}

export interface WorkspaceApplyStepPatch {
  status?: WorkspaceApplyStepStatus
  actualDigest?: string | null
  errorCode?: string | null
}

export interface WorkspaceApplyRepo {
  find(id: string): WorkspaceApplyOperationRecord | undefined
  findActive(changesetId: string): WorkspaceApplyOperationRecord | undefined
  listRecovery(): WorkspaceApplyOperationRecord[]
  add(operation: WorkspaceApplyOperationRecord, steps: readonly WorkspaceApplyStepRecord[]): void
  updateOperation(id: string, patch: WorkspaceApplyOperationPatch): WorkspaceApplyOperationRecord | undefined
  updateStep(operationId: string, stepNo: number, patch: WorkspaceApplyStepPatch): WorkspaceApplyStepRecord | undefined
  listSteps(operationId: string): WorkspaceApplyStepRecord[]
}
