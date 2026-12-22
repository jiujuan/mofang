// Trusted file I/O port for sealed workspace changes: preview against the real target, persist an immutable
// apply plan and apply/verify one step at a time. No host path or user body enters public contracts.
import type { WorkspaceChangeSummary } from './workspace-provider.js'
import type { WorkspaceApplyAction, WorkspaceApplyStepStatus } from './workspace-apply-repo.js'

export interface WorkspaceChangeManifestItem {
  path: string
  operation: 'added' | 'modified' | 'deleted'
  type: 'file'
  sha256?: string
  size_bytes?: number
  baseline_sha256?: string
}

export interface WorkspaceChangeManifest {
  schema_version: 1
  task_id: string
  execution_id: string
  baseline_ref: string
  items: readonly WorkspaceChangeManifestItem[]
  summary: WorkspaceChangeSummary
}

export interface WorkspaceChangeConflict {
  path: string
  kind: 'modified' | 'deleted' | 'type_changed' | 'case_collision'
}

export interface WorkspaceChangeConflictChoice {
  path: string
  choice: 'overwrite' | 'keep_both' | 'skip'
}

export interface WorkspaceChangePreviewItem {
  path: string
  action: WorkspaceApplyAction
  target_path?: string
}

export interface WorkspaceChangePreview {
  items: WorkspaceChangePreviewItem[]
  conflicts: WorkspaceChangeConflict[]
  previewDigest: string
  targetRootResolved: string
  // Trusted internal plan body bound to the digest; never exposed through public DTOs.
  plan: readonly WorkspaceChangePlanItem[]
}

export interface WorkspaceChangePlanItem {
  path: string
  action: WorkspaceApplyAction
  sourceRef: string | null
  targetPath: string | null
  expectedBefore: string | null
  expectedAfter: string | null
}

export interface WorkspaceChangePlan {
  changesetId: string
  operationId: string
  previewDigest: string
  targetRoot: string
  targetRootResolved: string
  directoryIdentity: string
  items: readonly WorkspaceChangePlanItem[]
}

export interface WorkspaceChangeStepResult {
  status: WorkspaceApplyStepStatus
  actualDigest: string | null
  errorCode?: string
}

export interface WorkspaceChangeFiles {
  readManifest(ref: string, digest: string): Promise<WorkspaceChangeManifest>
  preview(input: {
    changesetId: string
    revision: number
    manifestRef: string
    manifest: WorkspaceChangeManifest
    targetRoot: string
    directoryIdentity: string
    conflicts: readonly WorkspaceChangeConflictChoice[]
  }): Promise<WorkspaceChangePreview>
  writePlan(changesetId: string, operationId: string, plan: WorkspaceChangePlan): Promise<string>
  readPlan(planRef: string): Promise<WorkspaceChangePlan>
  applyStep(input: {
    planRef: string
    stepNo: number
    assertGeneration?: () => void
  }): Promise<WorkspaceChangeStepResult>
  inspectStep(input: { planRef: string; stepNo: number }): Promise<WorkspaceChangeStepResult>
}
