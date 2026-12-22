// Tool call timeline projection: folds formal tool.* session events and approval views into ordered, redacted
// tool-call cards. Only contract fields (tool id, argument hash/summary, decision, bounded summaries) are read.
import type {
  ApprovalStatus, ApprovalView, SessionEvent, ToolPolicyDecisionKind, ToolPolicyReasonCode,
} from '@mofang/contracts/public'

export type ToolCallStatus =
  | 'running' | 'succeeded' | 'failed' | 'pending' | 'denied' | 'expired' | 'invalidated'

export interface ToolCallView {
  id: string
  executionId: string
  toolName: string
  argumentSummary: string
  argumentsHash?: string | undefined
  status: ToolCallStatus
  reasonCode?: string | undefined
  durationMs?: number | undefined
  resultSummary?: string | undefined
  errorSummary?: string | undefined
  approvalId?: string | undefined
  repeatCount?: number | undefined
}

interface MutableCall {
  id: string
  executionId: string
  toolName: string
  argumentSummary: string
  argumentsHash?: string | undefined
  decision?: ToolPolicyDecisionKind | undefined
  reasonCode?: string | undefined
  status: ToolCallStatus
  durationMs?: number | undefined
  resultSummary?: string | undefined
  errorSummary?: string | undefined
  approvalId?: string | undefined
  requestId?: string | undefined
  hasDecision: boolean
  settled: boolean
}

const statusByApproval: Record<ApprovalStatus, ToolCallStatus> = {
  Pending: 'pending',
  Approved: 'running',
  Rejected: 'denied',
  Expired: 'expired',
  Cancelled: 'invalidated',
  Superseded: 'invalidated',
  Invalidated: 'invalidated',
}

function approvalMatches(approval: ApprovalView, call: MutableCall): boolean {
  return approval.execution_id === call.executionId &&
    approval.tool_name === call.toolName &&
    approval.arguments_hash === call.argumentsHash
}

function approvalMatchesDecision(status: ApprovalStatus, decision: ToolPolicyDecisionKind): boolean {
  return decision === 'allow' ? status === 'Approved' : status !== 'Pending' && status !== 'Approved'
}

// Final approval outcomes carry their own lifecycle reason; keep expired/invalidated distinct from plain denials.
const denyStatusByReason: Partial<Record<ToolPolicyReasonCode, ToolCallStatus>> = {
  approval_timed_out: 'expired',
  approval_invalidated: 'invalidated',
  approval_cancelled: 'invalidated',
  execution_stopped: 'invalidated',
}

function fromDecision(call: MutableCall, decision: ToolPolicyDecisionKind, reasonCode: ToolPolicyReasonCode) {
  call.decision = decision
  if (decision === 'allow') call.status = 'running'
  else if (decision === 'deny') call.status = denyStatusByReason[reasonCode] ?? 'denied'
  else call.status = 'pending'
}

// Folds ordered tool events for one turn; approvals attach by execution, tool id and argument hash so duplicate
// identical calls consume approvals in request order.
export function projectToolCalls(
  events: readonly SessionEvent[],
  approvals: readonly ApprovalView[] = [],
): ToolCallView[] {
  const calls: MutableCall[] = []
  const usedApprovals = new Set<string>()
  const byRequestId = new Map<string, MutableCall>()

  function create(executionId: string, id: string, toolName: string, summary: string, hash?: string): MutableCall {
    const call: MutableCall = {
      id, executionId, toolName, argumentSummary: summary, argumentsHash: hash,
      status: 'running', hasDecision: false, settled: false,
    }
    calls.push(call)
    return call
  }

  // A request can be decided more than once: first require_approval, then the final settlement (allow/deny).
  // Both decisions belong to the same card, so the final one updates the awaiting-approval call in place.
  function findDecisionTarget(
    executionId: string, toolName: string, argumentsHash: string | undefined, decision: ToolPolicyDecisionKind,
  ): MutableCall | undefined {
    const matches = (call: MutableCall) => call.executionId === executionId && call.toolName === toolName &&
      call.argumentsHash === argumentsHash
    const fresh = [...calls].reverse().find(call => matches(call) && !call.hasDecision)
    if (decision === 'require_approval' || fresh) return fresh
    const awaiting = calls.filter(call => matches(call) && call.decision === 'require_approval' && !call.settled)
    if (awaiting.length) {
      // Prefer the call whose attached approval already reached a terminal state; otherwise settle in request order.
      const settled = awaiting.filter(call => {
        const approval = call.approvalId
          ? approvals.find(item => item.approval_id === call.approvalId)
          : undefined
        return approval !== undefined && approvalMatchesDecision(approval.status, decision)
      })
      return (settled.length ? settled : awaiting)[0]
    }
    // A worker-side denial after an allow decision still belongs to the same, not-yet-started call.
    return [...calls].reverse().find(call =>
      matches(call) && call.decision === 'allow' && call.status === 'running' && !call.requestId)
  }

  function attachApproval(call: MutableCall) {
    if (call.decision !== 'require_approval') return
    const candidate = approvals
      .filter(approval => !usedApprovals.has(approval.approval_id) && approvalMatches(approval, call))
      .sort((left, right) => left.requested_at - right.requested_at || left.approval_id.localeCompare(right.approval_id))[0]
    if (!candidate) return
    usedApprovals.add(candidate.approval_id)
    call.approvalId = candidate.approval_id
    call.status = statusByApproval[candidate.status]
    if (candidate.decision_reason) call.reasonCode = candidate.decision_reason
  }

  function nextRunning(toolName: string): MutableCall | undefined {
    return calls.find(call => !call.requestId && call.toolName === toolName && call.status === 'running')
  }

  for (const event of events) {
    switch (event.event_type) {
      case 'tool.requested':
        create(event.execution_id, event.event_id, event.payload.tool_name, event.payload.argument_summary,
          event.payload.arguments_hash)
        break
      case 'tool.decided': {
        const { tool_name: toolName, arguments_hash: argumentsHash, argument_summary: summary, decision, reason_code: reasonCode } = event.payload
        const call = findDecisionTarget(event.execution_id, toolName, argumentsHash, decision) ??
          create(event.execution_id, event.event_id, toolName, summary, argumentsHash)
        call.hasDecision = true
        if (decision !== 'require_approval') call.settled = true
        call.argumentSummary = summary || call.argumentSummary
        call.reasonCode = reasonCode
        fromDecision(call, decision, reasonCode)
        attachApproval(call)
        break
      }
      case 'tool.started': {
        const call = byRequestId.get(event.payload.request_id) ??
          nextRunning(event.payload.tool_name) ??
          create(event.execution_id, event.event_id, event.payload.tool_name, event.payload.tool_name)
        call.requestId = event.payload.request_id
        byRequestId.set(event.payload.request_id, call)
        call.status = 'running'
        break
      }
      case 'tool.finished':
      case 'tool.failed': {
        const call = byRequestId.get(event.payload.request_id) ??
          nextRunning(event.payload.tool_name) ??
          create(event.execution_id, event.event_id, event.payload.tool_name, event.payload.tool_name)
        call.requestId = event.payload.request_id
        byRequestId.set(event.payload.request_id, call)
        if (event.event_type === 'tool.finished') {
          call.status = 'succeeded'
          call.resultSummary = event.payload.result_summary
        } else {
          call.status = 'failed'
          call.errorSummary = event.payload.error_summary
        }
        if (event.payload.duration_ms !== undefined) call.durationMs = event.payload.duration_ms
        break
      }
      default:
        break
    }
  }

  return calls.map(call => ({
    id: call.id, executionId: call.executionId, toolName: call.toolName,
    argumentSummary: call.argumentSummary, argumentsHash: call.argumentsHash,
    status: call.status, reasonCode: call.reasonCode, durationMs: call.durationMs,
    resultSummary: call.resultSummary, errorSummary: call.errorSummary, approvalId: call.approvalId,
  }))
}

function sameDeniedRun(left: ToolCallView, right: ToolCallView): boolean {
  return left.status === 'denied' && right.status === 'denied' &&
    left.executionId === right.executionId && left.toolName === right.toolName &&
    left.argumentSummary === right.argumentSummary && left.reasonCode === right.reasonCode &&
    left.approvalId === right.approvalId
}

// Collapses adjacent identical denied calls into one card with a repeat count so repeated local rejections stay
// readable while still showing how many requests were refused; every other call stays one card per request.
export function collapseAdjacentDenials(calls: readonly ToolCallView[]): ToolCallView[] {
  const collapsed: ToolCallView[] = []
  for (const call of calls) {
    const previous = collapsed.at(-1)
    if (previous && sameDeniedRun(previous, call)) {
      collapsed[collapsed.length - 1] = { ...previous, repeatCount: (previous.repeatCount ?? 1) + 1 }
      continue
    }
    collapsed.push(call)
  }
  return collapsed
}
