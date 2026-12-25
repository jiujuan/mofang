// Pure tool decision outcome mapping: converts approval records and stored decisions into worker-facing outcomes.
import { toolPolicyReasonCodes, type ToolPolicyReasonCode } from '@mofang/contracts/public'
import type { ApprovalRecord } from '../dependencies.js'
import type { ToolDecisionRecord } from './execution-repo.js'

/** Outcome delivered to the Worker and recorded on the timeline for one tool request. */
export interface ToolRequestOutcome {
  decision: 'allow' | 'deny' | 'pending_approval'
  reasonCode: ToolPolicyReasonCode
  toolName: string
  argumentsHash: string
  argumentSummary: string
}

/** Keeps a persisted reason only when it is a known policy code; stale rows fall back to the caller's code. */
export function reasonCodeOf(value: string | null | undefined, fallback: ToolPolicyReasonCode): ToolPolicyReasonCode {
  return value && (toolPolicyReasonCodes as readonly string[]).includes(value)
    ? value as ToolPolicyReasonCode : fallback
}

/** Maps an approval's lifecycle status to the outcome the Worker must observe. */
export function outcomeFromApproval(approval: ApprovalRecord): ToolRequestOutcome {
  const common = {
    toolName: approval.toolName, argumentsHash: approval.argumentsHash,
    argumentSummary: approval.argumentSummary,
  }
  switch (approval.status) {
    case 'Approved':
      return { ...common, decision: 'allow', reasonCode: reasonCodeOf(approval.decisionReason, 'approval_granted') }
    case 'Rejected':
      return { ...common, decision: 'deny', reasonCode: reasonCodeOf(approval.decisionReason, 'approval_rejected') }
    case 'Pending':
      return { ...common, decision: 'pending_approval', reasonCode: 'approval_required' }
    case 'Expired':
      return { ...common, decision: 'deny', reasonCode: 'approval_timed_out' }
    case 'Cancelled':
      return { ...common, decision: 'deny', reasonCode: 'execution_stopped' }
    case 'Superseded':
      return { ...common, decision: 'deny', reasonCode: 'approval_invalidated' }
    case 'Invalidated':
      return { ...common, decision: 'deny', reasonCode: reasonCodeOf(approval.decisionReason, 'approval_invalidated') }
  }
}

/** Restores a previously stored decision so replayed requests answer with the original outcome. */
export function outcomeOfRecord(record: ToolDecisionRecord): ToolRequestOutcome {
  return {
    decision: record.decision, reasonCode: record.reasonCode, toolName: record.toolName,
    argumentsHash: record.argumentsHash, argumentSummary: record.argumentSummary,
  }
}

/** Builds a deny outcome from the approval metadata that requested the tool. */
export function deniedOutcome(approval: ApprovalRecord, reasonCode: ToolPolicyReasonCode): ToolRequestOutcome {
  return {
    decision: 'deny', reasonCode, toolName: approval.toolName,
    argumentsHash: approval.argumentsHash, argumentSummary: approval.argumentSummary,
  }
}

/** Applies a newly settled outcome to an existing decision row, keeping its revision and creation data. */
export function updateToolDecisionOutcome(existing: ToolDecisionRecord, outcome: ToolRequestOutcome,
  approvalId: string, now: number): ToolDecisionRecord {
  return {
    ...existing, decision: outcome.decision, reasonCode: outcome.reasonCode,
    approvalId, updatedAt: now,
  }
}

/** Creates the first decision row for a request from identity fields and the computed outcome. */
export function buildToolDecisionRecord(base: {
  executionId: string; requestId: string; generation: string; commandId: string
  revision: number; createdAt: number; approvalId: string | null
}, outcome: ToolRequestOutcome, now: number): ToolDecisionRecord {
  return {
    ...base, decision: outcome.decision, reasonCode: outcome.reasonCode, toolName: outcome.toolName,
    argumentsHash: outcome.argumentsHash, argumentSummary: outcome.argumentSummary, updatedAt: now,
  }
}

/** Marks an existing decision as denied by the Worker without replacing the approval it points at. */
export function denyExistingToolDecision(existing: ToolDecisionRecord, reasonCode: ToolPolicyReasonCode,
  now: number): ToolDecisionRecord {
  return { ...existing, decision: 'deny', reasonCode, updatedAt: now }
}
