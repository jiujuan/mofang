// Tool approval module: decides tool requests, persists decisions and owns the approval lifecycle.
import {
  defaultApprovalDeadlineMs, workerCommandSchema,
  type WorkerToolEvent, type WorkerToolRequest, type WorkerToolResult,
} from '@mofang/contracts/internal'
import { toolPolicyReasonCodes, type ToolPolicyReasonCode } from '@mofang/contracts/public'
import type { ApprovalRecord, LocalTransaction, ServiceDependencies, ToolDecisionRecord } from '../dependencies.js'
import { decideToolCall } from '../governance/tool-policy.js'
import { loadToolPolicySnapshot } from '../governance/tool-policy-snapshot.js'
import {
  normalizeToolName, sanitizeToolSummary, stripControlCharacters, writeToolDecisionEvents, writeToolEvent,
  type ToolRequestOutcome, type WorkerConnection,
} from './control-support.js'
import { isInspectableExecutionState, isLiveExecutionState } from './state-machine.js'

interface ToolApprovalDeps extends Pick<ServiceDependencies, 'transaction' | 'clock' | 'newId' | 'hash'> {
  connection(): WorkerConnection | undefined
  approvalTtlMs?: number
}

interface DecisionDelivery {
  approval: ApprovalRecord
  outcome: ToolRequestOutcome
  revision: number | undefined
}

function reasonCodeOf(value: string | null | undefined, fallback: ToolPolicyReasonCode): ToolPolicyReasonCode {
  return value && (toolPolicyReasonCodes as readonly string[]).includes(value)
    ? value as ToolPolicyReasonCode : fallback
}

function outcomeFromApproval(approval: ApprovalRecord): ToolRequestOutcome {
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

function outcomeOfRecord(record: ToolDecisionRecord): ToolRequestOutcome {
  return {
    decision: record.decision, reasonCode: record.reasonCode, toolName: record.toolName,
    argumentsHash: record.argumentsHash, argumentSummary: record.argumentSummary,
  }
}

function deniedOutcome(approval: ApprovalRecord, reasonCode: ToolPolicyReasonCode): ToolRequestOutcome {
  return {
    decision: 'deny', reasonCode, toolName: approval.toolName,
    argumentsHash: approval.argumentsHash, argumentSummary: approval.argumentSummary,
  }
}

export function createToolApproval(deps: ToolApprovalDeps) {
  const { transaction, clock, newId, hash, connection } = deps
  const approvalTtlMs = deps.approvalTtlMs ?? defaultApprovalDeadlineMs

  function sendToolDecision(peer: WorkerConnection, input: {
    executionId: string; requestId: string; revision: number
  }, outcome: ToolRequestOutcome) {
    try {
      peer.send(workerCommandSchema.parse({
        version: 1, kind: 'worker.command', generation: peer.generation, command_id: newId(),
        command: 'tool_decision', execution_id: input.executionId, revision: input.revision,
        request_id: input.requestId, decision: outcome.decision, reason_code: outcome.reasonCode,
      }))
    } catch {
      // A closing peer leaves the request pending until timeout or stop reconciliation.
    }
  }

  function notifyDecision(delivery: DecisionDelivery) {
    if (delivery.revision === undefined) return
    const peer = connection()
    if (!peer || peer.generation !== delivery.approval.generation) return
    sendToolDecision(peer, {
      executionId: delivery.approval.executionId, requestId: delivery.approval.requestId,
      revision: delivery.revision,
    }, delivery.outcome)
  }

  function saveOutcome(tx: LocalTransaction, approval: ApprovalRecord, outcome: ToolRequestOutcome,
    now: number, revision: number | undefined) {
    const existing = tx.toolDecisions.get(approval.executionId, approval.requestId)
    if (existing) {
      tx.toolDecisions.save({
        ...existing, decision: outcome.decision, reasonCode: outcome.reasonCode,
        approvalId: approval.id, updatedAt: now,
      })
      return existing.revision
    }
    if (revision === undefined) return undefined
    tx.toolDecisions.save({
      executionId: approval.executionId, requestId: approval.requestId,
      generation: approval.generation, commandId: approval.commandId, revision,
      decision: outcome.decision, reasonCode: outcome.reasonCode,
      toolName: outcome.toolName, argumentsHash: outcome.argumentsHash,
      argumentSummary: outcome.argumentSummary, approvalId: approval.id,
      createdAt: approval.requestedAt, updatedAt: now,
    })
    return revision
  }

  // Updated decision and final timeline event only when the approval still owns its execution command.
  function settleApprovalDecision(tx: LocalTransaction, approval: ApprovalRecord,
    outcome: ToolRequestOutcome, suffix: string, now: number): number | undefined {
    const existing = tx.toolDecisions.get(approval.executionId, approval.requestId)
    const row = tx.tasks.execution(approval.executionId)
    const bound = row && row.start.id === approval.commandId &&
      row.start.generation === approval.generation ? row : undefined
    const revision = existing?.revision ?? bound?.start.revision
    saveOutcome(tx, approval, outcome, now, revision)
    if (bound) {
      writeToolEvent(deps, tx, bound, {
        type: 'tool.decided', source: 'platform',
        sourceKey: approval.requestId + suffix, occurredAt: now,
        payload: {
          tool_name: outcome.toolName, arguments_hash: outcome.argumentsHash,
          decision: outcome.decision, reason_code: outcome.reasonCode,
          argument_summary: outcome.argumentSummary,
        },
      })
    }
    return revision
  }

  function resolveOutcome(tx: LocalTransaction, executionId: string, requestId: string,
    now = clock()): { outcome: ToolRequestOutcome; revision: number | undefined } | undefined {
    const record = tx.toolDecisions.get(executionId, requestId)
    const approval = tx.approvals.findByTool(executionId, requestId)
    if (!record && !approval) return undefined
    if (record) {
      if (record.decision === 'pending_approval' && approval && approval.status !== 'Pending') {
        const outcome = outcomeFromApproval(approval)
        tx.toolDecisions.save({
          ...record, decision: outcome.decision, reasonCode: outcome.reasonCode,
          approvalId: approval.id, updatedAt: now,
        })
        return { outcome, revision: record.revision }
      }
      return { outcome: outcomeOfRecord(record), revision: record.revision }
    }
    if (!approval) return undefined
    const outcome = outcomeFromApproval(approval)
    const row = tx.tasks.execution(executionId)
    const revision = row && row.start.id === approval.commandId &&
      row.start.generation === approval.generation ? row.start.revision : undefined
    if (revision !== undefined) {
      tx.toolDecisions.save({
        executionId, requestId, generation: approval.generation, commandId: approval.commandId, revision,
        decision: outcome.decision, reasonCode: outcome.reasonCode, toolName: outcome.toolName,
        argumentsHash: outcome.argumentsHash, argumentSummary: outcome.argumentSummary,
        approvalId: approval.id, createdAt: approval.requestedAt, updatedAt: now,
      })
    }
    return { outcome, revision }
  }

  function handleToolRequest(request: WorkerToolRequest) {
    const peer = connection()
    if (!peer || request.generation !== peer.generation) return
    const known = transaction(tx => resolveOutcome(tx, request.execution_id, request.request_id))
    if (known) {
      sendToolDecision(peer, {
        executionId: request.execution_id, requestId: request.request_id,
        revision: known.revision ?? request.revision,
      }, known.outcome)
      return
    }
    const outcome = transaction(tx => {
      const row = tx.tasks.execution(request.execution_id)
      if (!row || row.start.id !== request.command_id || row.start.generation !== peer.generation ||
          row.start.revision !== request.revision) return undefined
      const toolName = normalizeToolName(request.tool_name)
      const reject = (reasonCode: ToolPolicyReasonCode, summary = sanitizeToolSummary(toolName)):
        ToolRequestOutcome => {
          const denied: ToolRequestOutcome = {
            decision: 'deny', reasonCode, toolName,
            argumentsHash: request.arguments_hash, argumentSummary: summary,
          }
          writeToolDecisionEvents(deps, tx, row, request, denied)
          return denied
        }
      if (!isLiveExecutionState(row.execution.state)) return reject('execution_stopped')
      if (request.allowed_roots.some(root => root !== '.')) return reject('invalid_arguments')
      if (request.symlinks.some(link => stripControlCharacters(link) !== link)) return reject('invalid_arguments')
      let computedHash: string
      try {
        computedHash = hash(JSON.stringify(request.arguments))
      } catch {
        return reject('invalid_arguments')
      }
      if (computedHash !== request.arguments_hash) return reject('invalid_arguments')
      const policy = loadToolPolicySnapshot(tx, row.execution.id)
      const binding = policy?.tools.find(tool => tool.tool_id === toolName)
      const target = binding
        ? { tool_id: binding.tool_id, status: 'enabled' as const, risk_level: binding.risk_level, rules: binding.rules }
        : { tool_id: toolName, status: 'unregistered' as const }
      const agentPolicy = policy
        ? { allowed_tools: policy.allowed_tools, approval_mode: policy.approval_mode }
        : { allowed_tools: [] as string[], approval_mode: 'none' as const }
      const decision = decideToolCall({
        tool: target, args: request.arguments, agentPolicy,
        executionContext: { allowed_roots: request.allowed_roots, symlinks: request.symlinks },
        approvalLevel: policy?.approval_level ?? 'auto',
      })
      const result: ToolRequestOutcome = {
        decision: decision.decision === 'require_approval' ? 'pending_approval' : decision.decision,
        reasonCode: decision.reason_code, toolName,
        argumentsHash: request.arguments_hash,
        argumentSummary: sanitizeToolSummary(decision.argument_summary),
      }
      writeToolDecisionEvents(deps, tx, row, request, result)
      let stored = result
      let approvalId: string | null = null
      if (result.decision === 'pending_approval') {
        const requesterId = tx.identity.account()?.actorId
        if (!requesterId) {
          stored = { ...result, decision: 'deny', reasonCode: 'approval_unavailable' }
          writeToolEvent(deps, tx, row, {
            type: 'tool.decided', source: 'platform', sourceKey: request.request_id + '-decided-revoked',
            occurredAt: clock(),
            payload: {
              tool_name: stored.toolName, arguments_hash: stored.argumentsHash, decision: 'deny',
              reason_code: stored.reasonCode, argument_summary: stored.argumentSummary,
            },
          })
        } else {
          const now = clock()
          const approval = tx.approvals.create({
            id: newId(), executionId: request.execution_id, commandId: request.command_id,
            generation: request.generation, requestId: request.request_id, toolName: result.toolName,
            riskLevel: binding?.risk_level === 'high' ? 'high' : 'low',
            argumentsHash: result.argumentsHash, argumentSummary: result.argumentSummary,
            requesterId, requestedAt: now, expiresAt: now + approvalTtlMs,
          })
          approvalId = approval.id
        }
      }
      const savedAt = clock()
      tx.toolDecisions.save({
        executionId: request.execution_id, requestId: request.request_id,
        generation: request.generation, commandId: request.command_id, revision: request.revision,
        decision: stored.decision, reasonCode: stored.reasonCode, toolName: stored.toolName,
        argumentsHash: stored.argumentsHash, argumentSummary: stored.argumentSummary,
        approvalId, createdAt: savedAt, updatedAt: savedAt,
      })
      return stored
    })
    if (!outcome) return
    sendToolDecision(peer, {
      executionId: request.execution_id, requestId: request.request_id,
      revision: request.revision,
    }, outcome)
  }

  function handleToolEvent(event: WorkerToolEvent) {
    const peer = connection()
    if (!peer || event.generation !== peer.generation) return
    transaction(tx => {
      const resolved = resolveOutcome(tx, event.execution_id, event.request_id)
      // Only lifecycle reports for an allowed request may enter the timeline.
      if (!resolved || resolved.outcome.decision !== 'allow') return
      const row = tx.tasks.execution(event.execution_id)
      if (!row || row.start.id !== event.command_id || row.start.generation !== peer.generation ||
          row.start.revision !== event.revision || !isInspectableExecutionState(row.execution.state)) return
      const detail = sanitizeToolSummary(event.detail ?? '', 512)
      if (event.status === 'started') {
        writeToolEvent(deps, tx, row, {
          type: 'tool.started', source: 'adapter', sourceKey: event.request_id + '-started',
          payload: { tool_name: resolved.outcome.toolName, request_id: event.request_id },
        })
        return
      }
      writeToolEvent(deps, tx, row, {
        type: event.status === 'finished' ? 'tool.finished' : 'tool.failed',
        source: 'adapter', sourceKey: event.request_id + '-' + event.status,
        payload: {
          tool_name: resolved.outcome.toolName, request_id: event.request_id,
          ...(event.duration_ms === undefined ? {} : { duration_ms: event.duration_ms }),
          ...(event.status === 'finished'
            ? { result_summary: detail || 'completed' }
            : { error_summary: detail || 'failed' }),
        },
      })
    })
  }

  // A Worker-side denial (fallback timeout, invalid arguments, stop, default deny) must reach the
  // timeline and audit. The Host is still the authoritative clock: this only records what the Worker did.
  function handleWorkerResult(result: WorkerToolResult) {
    const peer = connection()
    if (!peer || result.generation !== peer.generation) return
    transaction(tx => {
      const resolved = resolveOutcome(tx, result.execution_id, result.request_id)
      if (!resolved) return
      if (resolved.outcome.decision === 'deny') return
      const approval = tx.approvals.findByTool(result.execution_id, result.request_id)
      if (approval && approval.status === 'Pending') {
        const now = clock()
        const approvalStatus = result.reason_code === 'approval_timed_out' ? 'Expired'
          : result.reason_code === 'execution_stopped' ? 'Cancelled' : 'Invalidated'
        if (approvalStatus === 'Expired') tx.approvals.expireOne(approval.id, now)
        else if (approvalStatus === 'Cancelled') tx.approvals.cancelForExecution(approval.executionId, now)
        else tx.approvals.invalidate(approval.id, now, result.reason_code)
        const outcome = deniedOutcome(approval, result.reason_code)
        settleApprovalDecision(tx, approval, outcome, '-worker-denied', now)
        tx.audit.add({
          id: newId(), actorId: approval.requesterId, role: 'System', operation: 'tool.execution',
          objectType: 'approval', objectId: approval.id, outcome: 'denied',
          reasonCode: result.reason_code, createdAt: now,
        })
        return
      }
      const now = clock()
      const occurredAt = Date.parse(result.occurred_at)
      const row = tx.tasks.execution(result.execution_id)
      if (!row || row.start.id !== result.command_id || row.start.generation !== peer.generation ||
          row.start.revision !== result.revision || !isInspectableExecutionState(row.execution.state)) return
      const outcome = resolved.outcome
      writeToolEvent(deps, tx, row, {
        type: 'tool.decided', source: 'adapter', sourceKey: result.request_id + '-worker-denied',
        occurredAt: Number.isFinite(occurredAt) ? occurredAt : now,
        payload: {
          tool_name: outcome.toolName, arguments_hash: outcome.argumentsHash, decision: 'deny',
          reason_code: result.reason_code, argument_summary: outcome.argumentSummary,
        },
      })
      tx.audit.add({
        id: newId(), actorId: row.task.ownerId, role: 'System', operation: 'tool.execution',
        objectType: 'tool_request', objectId: result.request_id, outcome: 'denied',
        reasonCode: result.reason_code, createdAt: now,
      })
      const record = tx.toolDecisions.get(result.execution_id, result.request_id)
      if (record) {
        tx.toolDecisions.save({
          ...record, decision: 'deny', reasonCode: result.reason_code, updatedAt: now,
        })
      } else if (approval) {
        tx.toolDecisions.save({
          executionId: approval.executionId, requestId: approval.requestId,
          generation: approval.generation, commandId: approval.commandId,
          revision: resolved.revision ?? row.start.revision,
          decision: 'deny', reasonCode: result.reason_code, toolName: outcome.toolName,
          argumentsHash: outcome.argumentsHash, argumentSummary: outcome.argumentSummary,
          approvalId: approval.id, createdAt: approval.requestedAt, updatedAt: now,
        })
      }
    })
  }

  function expireApprovals() {
    const deliveries = transaction(tx => {
      const now = clock()
      const settled: DecisionDelivery[] = []
      for (const approval of tx.approvals.expire(now)) {
        const outcome = deniedOutcome(approval, 'approval_timed_out')
        const revision = settleApprovalDecision(tx, approval, outcome, '-decided-final', now)
        tx.audit.add({
          id: newId(), actorId: approval.requesterId, role: 'System', operation: 'tool.execution',
          objectType: 'approval', objectId: approval.id, outcome: 'Expired',
          reasonCode: 'approval_timed_out', createdAt: now,
        })
        settled.push({ approval, outcome, revision })
      }
      return settled
    })
    for (const delivery of deliveries) notifyDecision(delivery)
  }

  function denyPendingApprovalsFor(executionId: string, reasonCode: ToolPolicyReasonCode) {
    const deliveries = transaction(tx => {
      const now = clock()
      const settled: DecisionDelivery[] = []
      for (const approval of tx.approvals.cancelForExecution(executionId, now)) {
        const outcome = deniedOutcome(approval, reasonCode)
        const revision = settleApprovalDecision(tx, approval, outcome, '-decided-final', now)
        tx.audit.add({
          id: newId(), actorId: approval.requesterId, role: 'System', operation: 'tool.execution',
          objectType: 'approval', objectId: approval.id, outcome: 'denied',
          reasonCode, createdAt: now,
        })
        settled.push({ approval, outcome, revision })
      }
      return settled
    })
    for (const delivery of deliveries) notifyDecision(delivery)
  }

  function invalidatePendingOnDisconnect() {
    transaction(tx => {
      const now = clock()
      for (const approval of tx.approvals.listPending()) {
        const invalidated = tx.approvals.invalidate(approval.id, now, 'worker_disconnected')
        if (!invalidated) continue
        const outcome = deniedOutcome(approval, 'worker_disconnected')
        settleApprovalDecision(tx, approval, outcome, '-decided-final', now)
        tx.audit.add({
          id: newId(), actorId: approval.requesterId, role: 'System', operation: 'tool.execution',
          objectType: 'approval', objectId: approval.id, outcome: 'denied',
          reasonCode: 'worker_disconnected', createdAt: now,
        })
      }
    })
  }

  function resolveApproval(
    approvalId: string, decision: 'approve' | 'reject', reasonOverride?: ToolPolicyReasonCode,
  ): boolean {
    const delivery = transaction(tx => {
      const approval = tx.approvals.get(approvalId)
      if (!approval) return undefined
      const defaultReason: ToolPolicyReasonCode = decision === 'approve' ? 'approval_granted'
        : approval.status === 'Expired' ? 'approval_timed_out'
          : approval.status === 'Invalidated' ? 'approval_invalidated' : 'approval_rejected'
      const reasonCode = reasonOverride ?? defaultReason
      const outcome: ToolRequestOutcome = {
        decision: decision === 'approve' ? 'allow' : 'deny', reasonCode,
        toolName: approval.toolName, argumentsHash: approval.argumentsHash,
        argumentSummary: approval.argumentSummary,
      }
      const now = clock()
      const revision = settleApprovalDecision(tx, approval, outcome, '-decided-final', now)
      if (revision === undefined) return undefined
      return { approval, outcome, revision }
    })
    if (!delivery) return false
    notifyDecision(delivery)
    return true
  }

  return {
    handleToolRequest, handleToolEvent, handleWorkerResult,
    expireApprovals, denyPendingApprovalsFor, invalidatePendingOnDisconnect, resolveApproval,
  }
}

export type ToolApproval = ReturnType<typeof createToolApproval>

