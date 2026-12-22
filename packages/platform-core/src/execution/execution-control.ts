// Execution control facade: wires evidence ingestion, tool approval and reconciliation modules.
import { defaultApprovalDeadlineMs } from '@mofang/contracts/internal'
import type { ToolPolicyReasonCode } from '@mofang/contracts/public'
import type { LocalSession } from '../identity/local-identity.js'
import type { ExecutionControlDependencies } from './execution-control-deps.js'
import { createEvidenceIngestion } from './evidence-ingestion.js'
import { createReconciliation } from './reconciliation.js'
import { createToolApproval } from './tool-approval.js'

export type { ExecutionControlDependencies } from './execution-control-deps.js'

const defaultApprovalTtlMs = defaultApprovalDeadlineMs

/** Composes the execution control cluster and exposes the host-facing operations over it. */
export function createExecutionControl(deps: ExecutionControlDependencies) {
  const approvalTtlMs = deps.approvalTtlMs ?? defaultApprovalTtlMs
  const approval = createToolApproval({ ...deps, approvalTtlMs })
  const evidence = createEvidenceIngestion(deps, approval)
  const reconciliation = createReconciliation(deps, approval, evidence)

  return {
    receive: evidence.receive,
    inspect: reconciliation.inspect,
    flushProgress: evidence.flushProgress,
    resolveApproval(approvalId: string, decision: 'approve' | 'reject', reasonOverride?: ToolPolicyReasonCode): boolean {
      evidence.flushProgress()
      return approval.resolveApproval(approvalId, decision, reasonOverride)
    },
    stageCandidate(executionId: string, text: string, digest: string) {
      deps.stage(executionId, text, digest)
    },
    tick(session: LocalSession) {
      evidence.flushProgress()
      approval.expireApprovals()
      return reconciliation.tick(session)
    },
    disconnect: reconciliation.disconnect,
    beginShutdown() {
      evidence.flushProgress()
      reconciliation.beginShutdown()
    },
    get hasActiveRun() {
      return reconciliation.hasActiveRun
    },
  }
}

export type ExecutionControl = ReturnType<typeof createExecutionControl>
