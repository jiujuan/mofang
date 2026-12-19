// Execution control: consumes worker evidence, drives state transitions, timeouts and reconciliation.
import {
  defaultApprovalDeadlineMs, parseWorkerResponse, piTaskSpecSchema, toolPolicySnapshotSchema, workerCommandSchema,
  workerProgressSchema, workerReportSchema, workerResponseSchema, workerToolEventSchema, workerToolRequestSchema,
  workerToolResultSchema,
  type ToolPolicySnapshot, type WorkerCommand, type WorkerProgress, type WorkerRunState,
  type WorkerToolEvent, type WorkerToolRequest, type WorkerToolResult,
} from '@mofang/contracts/internal'
import type { ToolPolicyReasonCode } from '@mofang/contracts/public'
import { filterSensitiveContent } from '../context/sensitive-filter.js'
import { bindExecutionSession } from '../context/context-repo.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { executionAnswerContent } from '../events/event-service.js'
import { decideToolCall } from '../governance/tool-policy.js'
import type { LocalSession } from '../identity/local-identity.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { recordAssistantMessage } from '../tasks/turn-transition.js'
import { defaultLeaseTtlMs, reclaimOrphanedSlots, renewSlots } from './lease.js'
import { buildOutcomeNotice, type OutcomeNoticeState } from './outcome-notice.js'
import { holdsSlots, isInspectableExecutionState, occupiedExecutionStates } from './state-machine.js'
import type { createScheduler } from './scheduler.js'
import { transitionExecution, type TaskTransition } from './transition.js'

interface WorkerConnection {
  generation: string
  isCurrent(): boolean
  send(command: WorkerCommand): void
  inspect(command: Extract<WorkerCommand, { command: 'inspect' }>): Promise<unknown>
}

interface ExecutionDependencies extends ServiceDependencies {
  queue: ReturnType<typeof createScheduler>
  connection(): WorkerConnection | undefined
  stage(executionId: string, text: string, digest: string): void
  /** Durable approval window; the start plan carries it and the Worker only adds a longer fallback. */
  approvalTtlMs?: number
}

interface ToolRequestOutcome {
  decision: 'allow' | 'deny' | 'pending_approval'
  reasonCode: ToolPolicyReasonCode
  toolName: string
  argumentsHash: string
  argumentSummary: string
}

interface PendingToolApproval {
  key: string
  approvalId: string
  generation: string
  executionId: string
  commandId: string
  revision: number
  requestId: string
  deadline: number
  toolName: string
  argumentsHash: string
  argumentSummary: string
}

const startAcknowledgementMs = 15_000
const stopGraceMs = 8_000
const defaultApprovalTtlMs = defaultApprovalDeadlineMs
const envelope = { kind: 'worker.command', version: 1 } as const

function stripControlCharacters(text: string): string {
  let result = ''
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    result += code <= 0x1f || code === 0x7f ? ' ' : text[index]
  }
  return result
}

function normalizeToolName(value: string): string {
  return stripControlCharacters(value).trim().slice(0, 128) || 'unknown'
}

function sanitizeToolSummary(text: string, max = 1024): string {
  return stripControlCharacters(filterSensitiveContent(text)).trim().slice(0, max)
}

function parseToolPolicy(contentJson: string | undefined): ToolPolicySnapshot | undefined {
  if (!contentJson) return undefined
  try {
    const parsed = JSON.parse(contentJson) as { tool_policy?: unknown }
    const policy = toolPolicySnapshotSchema.safeParse(parsed?.tool_policy)
    return policy.success ? policy.data : undefined
  } catch {
    return undefined
  }
}

function runtimeOf(row: TaskRecord): 'pi' | 'codex' {
  try {
    const parsed = piTaskSpecSchema.safeParse(JSON.parse(row.specJson))
    if (parsed.success) return parsed.data.binding.runtime
  } catch {
    // Malformed specs fall back to the default runtime for binding attribution only.
  }
  return 'pi'
}

type PlannedAction = {
  row: TaskRecord
  command?: Extract<WorkerCommand, { command: 'interrupt' }>
  reconcile?: boolean
}

export function createExecutionControl({
  transaction, clock, newId, hash, queue, connection, stage,
  approvalTtlMs = defaultApprovalTtlMs,
}: ExecutionDependencies) {
  let pending: Promise<void> | undefined
  let closing = false
  let lastInspection: { executionId: string; generation: string; at: number } | undefined
  const toolOutcomes = new Map<string, ToolRequestOutcome>()
  const pendingApprovals = new Map<string, PendingToolApproval>()

  function toolKey(generation: string, executionId: string, requestId: string): string {
    return generation + '|' + executionId + '|' + requestId
  }

  function writeToolEvent(tx: LocalTransaction, row: TaskRecord, input: {
    type: 'tool.requested' | 'tool.decided' | 'tool.started' | 'tool.finished' | 'tool.failed'
    sourceKey: string
    payload: Record<string, unknown>
    source: 'platform' | 'adapter'
    occurredAt?: number
  }) {
    const now = clock()
    tx.events.appendContent(row, {
      id: newId(), type: input.type, payloadJson: JSON.stringify(input.payload),
      sourceKey: input.sourceKey, occurredAt: input.occurredAt ?? now, now, source: input.source,
    })
  }

  function writeToolDecisionEvents(tx: LocalTransaction, row: TaskRecord, request: WorkerToolRequest,
    outcome: ToolRequestOutcome) {
    const occurredAt = clock()
    writeToolEvent(tx, row, {
      type: 'tool.requested', source: 'platform', sourceKey: request.request_id + '-requested', occurredAt,
      payload: {
        tool_name: outcome.toolName, arguments_hash: outcome.argumentsHash, argument_summary: outcome.argumentSummary,
      },
    })
    writeToolEvent(tx, row, {
      type: 'tool.decided', source: 'platform', sourceKey: request.request_id + '-decided-0', occurredAt,
      payload: {
        tool_name: outcome.toolName, arguments_hash: outcome.argumentsHash,
        decision: outcome.decision === 'pending_approval' ? 'require_approval' : outcome.decision,
        reason_code: outcome.reasonCode, argument_summary: outcome.argumentSummary,
      },
    })
  }

  function sendToolDecision(peer: WorkerConnection, input: {
    executionId: string; requestId: string; revision: number; commandId: string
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

  function settlePendingApproval(entry: PendingToolApproval, outcome: ToolRequestOutcome, options: {
    quiet?: boolean
    suffix?: string
    approvalStatus?: 'Expired' | 'Cancelled' | 'Invalidated'
  } = {}) {
    if (!pendingApprovals.delete(entry.key)) return false
    const now = clock()
    transaction(tx => {
      const row = tx.tasks.execution(entry.executionId)
      if (!row || row.start.id !== entry.commandId || row.start.generation !== entry.generation) return
      writeToolEvent(tx, row, {
        type: 'tool.decided', source: 'platform', sourceKey: entry.requestId + (options.suffix ?? '-decided-final'),
        occurredAt: now,
        payload: {
          tool_name: outcome.toolName, arguments_hash: outcome.argumentsHash, decision: outcome.decision,
          reason_code: outcome.reasonCode, argument_summary: outcome.argumentSummary,
        },
      })
      const approval = tx.approvals.get(entry.approvalId)
      if (approval && options.approvalStatus && approval.status === 'Pending') {
        if (options.approvalStatus === 'Expired') tx.approvals.expire(now)
        else if (options.approvalStatus === 'Cancelled') tx.approvals.cancelForExecution(entry.executionId, now)
        else tx.approvals.invalidate(entry.approvalId, now, outcome.reasonCode)
        tx.audit.add({
          id: newId(), actorId: approval.requesterId, role: 'Member', operation: 'tool.execution',
          objectType: 'approval', objectId: entry.approvalId, outcome: 'denied', reasonCode: outcome.reasonCode,
          createdAt: now,
        })
      }
    })
    toolOutcomes.set(entry.key, outcome)
    if (!options.quiet) {
      const peer = connection()
      if (peer && peer.generation === entry.generation) {
        sendToolDecision(peer, {
          executionId: entry.executionId, requestId: entry.requestId, revision: entry.revision, commandId: entry.commandId,
        }, outcome)
      }
    }
    return true
  }

  function finalizePendingApproval(entry: PendingToolApproval, reasonCode: ToolPolicyReasonCode, options: {
    quiet?: boolean
    suffix?: string
    approvalStatus?: 'Expired' | 'Cancelled' | 'Invalidated'
  } = {}) {
    settlePendingApproval(entry, {
      decision: 'deny', reasonCode, toolName: entry.toolName,
      argumentsHash: entry.argumentsHash, argumentSummary: entry.argumentSummary,
    }, options)
  }

  function expireToolApprovals() {
    const now = clock()
    // Durable requests survive a host restart; expire them even without an in-memory entry.
    transaction(tx => {
      for (const approval of tx.approvals.expire(now)) {
        tx.audit.add({
          id: newId(), actorId: approval.requesterId, role: 'Member', operation: 'tool.execution',
          objectType: 'approval', objectId: approval.id, outcome: 'Expired', reasonCode: 'approval_timed_out',
          createdAt: now,
        })
      }
    })
    for (const entry of [...pendingApprovals.values()]) {
      if (entry.deadline <= now) {
        finalizePendingApproval(entry, 'approval_timed_out', { approvalStatus: 'Expired' })
      }
    }
  }

  function denyPendingApprovalsFor(executionId: string, reasonCode: ToolPolicyReasonCode) {
    for (const entry of [...pendingApprovals.values()]) {
      if (entry.executionId === executionId) {
        finalizePendingApproval(entry, reasonCode, { approvalStatus: 'Cancelled' })
      }
    }
    transaction(tx => {
      const now = clock()
      for (const approval of tx.approvals.cancelForExecution(executionId, now)) {
        tx.audit.add({
          id: newId(), actorId: approval.requesterId, role: 'Member', operation: 'tool.execution',
          objectType: 'approval', objectId: approval.id, outcome: 'Cancelled', reasonCode,
          createdAt: now,
        })
      }
    })
  }

  function handleToolRequest(request: WorkerToolRequest) {
    const peer = connection()
    if (!peer || request.generation !== peer.generation) return
    const key = toolKey(request.generation, request.execution_id, request.request_id)
    const known = toolOutcomes.get(key)
    if (known) {
      // A retransmitted request returns the same decision without duplicating timeline events.
      sendToolDecision(peer, {
        executionId: request.execution_id, requestId: request.request_id,
        revision: request.revision, commandId: request.command_id,
      }, known)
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
          writeToolDecisionEvents(tx, row, request, denied)
          return denied
        }
      if (row.execution.state !== 'Starting' && row.execution.state !== 'Running') {
        return reject('execution_stopped')
      }
      // The Host is the sole authority: claimed roots are limited to the execution cwd and facts are bounded.
      if (request.allowed_roots.some(root => root !== '.')) return reject('invalid_arguments')
      if (request.symlinks.some(link => stripControlCharacters(link) !== link)) return reject('invalid_arguments')
      let computedHash: string
      try {
        computedHash = hash(JSON.stringify(request.arguments))
      } catch {
        return reject('invalid_arguments')
      }
      if (computedHash !== request.arguments_hash) return reject('invalid_arguments')
      const policy = parseToolPolicy(tx.context.policyContent(row.execution.id))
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
      })
      const result: ToolRequestOutcome = {
        decision: decision.decision === 'require_approval' ? 'pending_approval' : decision.decision,
        reasonCode: decision.reason_code, toolName,
        argumentsHash: request.arguments_hash,
        argumentSummary: sanitizeToolSummary(decision.argument_summary),
      }
      writeToolDecisionEvents(tx, row, request, result)
      if (result.decision === 'pending_approval') {
        const requesterId = tx.identity.account()?.actorId
        if (!requesterId) {
          const denied: ToolRequestOutcome = { ...result, decision: 'deny', reasonCode: 'approval_unavailable' }
          writeToolEvent(tx, row, {
            type: 'tool.decided', source: 'platform', sourceKey: request.request_id + '-decided-revoked',
            occurredAt: clock(),
            payload: {
              tool_name: denied.toolName, arguments_hash: denied.argumentsHash, decision: 'deny',
              reason_code: denied.reasonCode, argument_summary: denied.argumentSummary,
            },
          })
          return denied
        }
        const now = clock()
        const approval = tx.approvals.create({
          id: newId(), executionId: request.execution_id, commandId: request.command_id,
          generation: request.generation, requestId: request.request_id, toolName: result.toolName,
          riskLevel: binding?.risk_level === 'high' ? 'high' : 'low',
          argumentsHash: result.argumentsHash, argumentSummary: result.argumentSummary,
          requesterId, requestedAt: now, expiresAt: now + approvalTtlMs,
        })
        pendingApprovals.set(key, {
          key, approvalId: approval.id, generation: request.generation, executionId: request.execution_id,
          commandId: request.command_id, revision: request.revision, requestId: request.request_id,
          deadline: approval.expiresAt, toolName: result.toolName,
          argumentsHash: result.argumentsHash, argumentSummary: result.argumentSummary,
        })
      }
      return result
    })
    if (!outcome) return
    toolOutcomes.set(key, outcome)
    sendToolDecision(peer, {
      executionId: request.execution_id, requestId: request.request_id,
      revision: request.revision, commandId: request.command_id,
    }, outcome)
  }

  function handleToolEvent(event: WorkerToolEvent) {
    const peer = connection()
    if (!peer || event.generation !== peer.generation) return
    const outcome = toolOutcomes.get(toolKey(event.generation, event.execution_id, event.request_id))
    // Only lifecycle reports for an allowed request may enter the timeline.
    if (!outcome || outcome.decision !== 'allow') return
    transaction(tx => {
      const row = tx.tasks.execution(event.execution_id)
      if (!row || row.start.id !== event.command_id || row.start.generation !== peer.generation ||
          row.start.revision !== event.revision || !isInspectableExecutionState(row.execution.state)) return
      const detail = sanitizeToolSummary(event.detail ?? '', 512)
      if (event.status === 'started') {
        writeToolEvent(tx, row, {
          type: 'tool.started', source: 'adapter', sourceKey: event.request_id + '-started',
          payload: { tool_name: outcome.toolName, request_id: event.request_id },
        })
        return
      }
      writeToolEvent(tx, row, {
        type: event.status === 'finished' ? 'tool.finished' : 'tool.failed',
        source: 'adapter', sourceKey: event.request_id + '-' + event.status,
        payload: {
          tool_name: outcome.toolName, request_id: event.request_id,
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
    const key = toolKey(result.generation, result.execution_id, result.request_id)
    const outcome = toolOutcomes.get(key)
    if (!outcome) return
    // A recorded deny means the Host or an earlier Worker report already settled this request.
    if (outcome.decision === 'deny') return
    const entry = [...pendingApprovals.values()].find(candidate => candidate.key === key)
    if (entry) {
      // Close the durable approval without sending a redundant decision back to the Worker.
      const approvalStatus = result.reason_code === 'approval_timed_out' ? 'Expired'
        : result.reason_code === 'execution_stopped' ? 'Cancelled' : 'Invalidated'
      finalizePendingApproval(entry, result.reason_code, { quiet: true, suffix: '-worker-denied', approvalStatus })
      return
    }
    const now = clock()
    const occurredAt = Date.parse(result.occurred_at)
    transaction(tx => {
      const row = tx.tasks.execution(result.execution_id)
      if (!row || row.start.id !== result.command_id || row.start.generation !== peer.generation ||
          row.start.revision !== result.revision || !isInspectableExecutionState(row.execution.state)) return
      writeToolEvent(tx, row, {
        type: 'tool.decided', source: 'adapter', sourceKey: result.request_id + '-worker-denied',
        occurredAt: Number.isFinite(occurredAt) ? occurredAt : now,
        payload: {
          tool_name: outcome.toolName, arguments_hash: outcome.argumentsHash, decision: 'deny',
          reason_code: result.reason_code, argument_summary: outcome.argumentSummary,
        },
      })
      tx.audit.add({
        id: newId(), actorId: row.task.ownerId, role: 'Member', operation: 'tool.execution',
        objectType: 'tool_request', objectId: result.request_id, outcome: 'denied',
        reasonCode: result.reason_code, createdAt: now,
      })
    })
  }

  function uncertain(row: TaskRecord, code: string) {
    transaction(tx => {
      const current = tx.tasks.execution(row.execution.id)
      if (current?.execution.revision === row.execution.revision && current.execution.state !== 'Unknown') {
        transitionExecution(tx, current, { state: 'Unknown', now: clock(), eventId: newId(), errorCode: code })
      }
    })
  }

  function applyRun(row: TaskRecord, commandId: string, generation: string, key: string, run: WorkerRunState,
    nativeSessionId?: string) {
    const { execution } = row
    const evidence = 'evidence' in run ? run.evidence : undefined
    const finalMessage = evidence?.outcome === 'normal' && evidence.candidate_text.trim()
      ? evidence.candidate_text : undefined
    const now = clock()
    const eventId = newId()
    const base = { eventId, now }
    let transition: TaskTransition | undefined
    let recordedEvidence: unknown = evidence ?? { state: run.state }
    // Unfinished terminal turns leave a resumable outcome notice; unknown states stay blocked for review instead.
    let notice: { state: OutcomeNoticeState; errorCode?: string | null; failurePhase?: string | null } | undefined
    if (run.state === 'running' && ['Starting', 'Recovering', 'Unknown'].includes(execution.state) &&
        execution.stopRequestedAt === null) transition = { ...base, state: 'Running' }
    if (evidence?.outcome === 'unknown' && execution.state !== 'Unknown') {
      transition = { ...base, state: 'Unknown', errorCode: evidence.reason }
    }
    if (evidence?.outcome === 'failed') {
      const failurePhase = evidence.evidence === 'not_started' ? 'preparation' : 'execution'
      const errorCode = 'code' in evidence ? evidence.code : evidence.evidence
      transition = { ...base, state: 'Failed', phase: failurePhase, errorCode }
      notice = { state: 'Failed', errorCode, failurePhase }
    }
    if (evidence?.outcome === 'interrupted') {
      const interrupt = transaction(({ executions }) => executions.interrupt(execution.id))
      if (interrupt?.id !== evidence.interrupt_command_id || interrupt.generation !== generation) return
      const state = execution.stopReason === 'timeout' ? 'TimedOut' : 'Interrupted'
      transition = { ...base, state }
      notice = { state }
    }
    if (evidence?.outcome === 'normal') {
      const { candidate_text: candidate, ...verified } = evidence
      const digest = hash(candidate)
      recordedEvidence = { ...verified, candidate_sha256: digest }
      try {
        if (!candidate.trim()) throw new Error('Empty candidate')
        stage(execution.id, candidate, digest)
        recordedEvidence = { ...verified, candidate_sha256: digest, source_event_id: eventId }
        transition = { ...base, state: 'Finalizing', evidence: verified }
      } catch {
        transition = { ...base, state: 'Failed', phase: 'delivery', errorCode: 'candidate_persistence_failed' }
      }
    }
    transaction(tx => {
      const { tasks, executions } = tx
      const current = tasks.execution(execution.id)
      if (current?.execution.revision !== execution.revision) return
      const saved = executions.recordReceipt({
        id: newId(), commandId, executionId: execution.id, generation, sourceKey: key,
        evidenceJson: JSON.stringify(recordedEvidence), receivedAt: now,
        ...(evidence?.outcome === 'interrupted' ? { confirmedStopped: true } : {}),
      })
      if (!saved) return
      if (nativeSessionId) {
        // Native identity (Codex thread id or Pi sessionId) is provenance for binding history,
        // keyed by the task's runtime; it never rewrites platform task/session/execution ids.
        // Same-execution repeats are idempotent and a changed native id ends the previous binding.
        try {
          bindExecutionSession(tx, {
            executionId: execution.id, runtime: runtimeOf(row), nativeSessionId, now, newId,
          })
        } catch {
          // A binding conflict (e.g. another live execution already owns the native id) must not
          // discard recorded evidence or block the state transition in the same transaction.
        }
      }
      if (transition) transitionExecution(tx, current, transition)
      if (finalMessage !== undefined) {
        recordAssistantMessage(tx, {
          id: newId(), sessionId: current.session.id, turnId: current.turn.id,
          turnNo: current.turn.turnNo, content: finalMessage, createdAt: now,
        })
      } else if (notice) {
        recordAssistantMessage(tx, {
          id: newId(), sessionId: current.session.id, turnId: current.turn.id, turnNo: current.turn.turnNo,
          kind: 'outcome_notice', createdAt: now,
          content: buildOutcomeNotice({ ...notice, partialAnswer: executionAnswerContent(tx.events, execution.id) }),
        })
      }
      if (run.state === 'finished') {
        executions.markCommand(current.start.id, 'settled', current.start.phase)
        const interrupt = executions.interrupt(execution.id)
        if (interrupt) executions.markCommand(interrupt.id, 'settled', interrupt.phase)
      }
    })
    // Any approval still waiting when the execution settles is denied; it is never replayed later.
    if (run.state === 'finished' || run.state === 'unknown') {
      denyPendingApprovalsFor(execution.id, 'execution_stopped')
    }
  }

  function recordProgress(progress: WorkerProgress) {
    const peer = connection()
    if (!peer || progress.generation !== peer.generation) return
    const now = clock()
    const occurredAt = Date.parse(progress.occurred_at)
    transaction(({ tasks, events }) => {
      const row = tasks.execution(progress.execution_id)
      if (!row || row.start.id !== progress.command_id ||
          row.start.generation !== peer.generation || row.start.revision !== progress.revision ||
          !['Starting', 'Running'].includes(row.execution.state)) return
      events.appendContent(row, {
        id: newId(), type: progress.channel === 'thinking' ? 'assistant.thinking' : 'assistant.answer',
        payloadJson: JSON.stringify({ delta: progress.delta }), sourceKey: progress.source_key,
        occurredAt: Number.isFinite(occurredAt) ? occurredAt : now, now,
      })
    })
  }

  function receive(raw: unknown) {
    const progress = workerProgressSchema.safeParse(raw)
    if (progress.success) {
      recordProgress(progress.data)
      return
    }
    const toolRequest = workerToolRequestSchema.safeParse(raw)
    if (toolRequest.success) {
      handleToolRequest(toolRequest.data)
      return
    }
    const toolEvent = workerToolEventSchema.safeParse(raw)
    if (toolEvent.success) {
      handleToolEvent(toolEvent.data)
      return
    }
    const toolResult = workerToolResultSchema.safeParse(raw)
    if (toolResult.success) {
      handleWorkerResult(toolResult.data)
      return
    }
    const peer = connection()
    if (!peer) return
    const report = workerReportSchema.safeParse(raw)
    const reply = workerResponseSchema.safeParse(raw)
    const message = report.data ?? reply.data
    if (!message || !('execution_id' in message) || message.generation !== peer.generation) return
    const source = transaction(({ tasks, executions }) => {
      const row = tasks.execution(message.execution_id)
      if (!row || !isInspectableExecutionState(row.execution.state)) return
      const command = row.start.id === message.command_id ? row.start : executions.interrupt(row.execution.id)
      if (command?.id === message.command_id && command.generation === peer.generation && command.revision === message.revision) {
        return { row, command }
      }
    })
    if (!source) return
    const { row, command } = source
    if (report.success) {
      applyRun(row, command.id, peer.generation, report.data.source_key, report.data.run, report.data.native_session_id)
    } else if (reply.success && (reply.data.command === 'start' && command.id === row.start.id ||
        reply.data.command === 'interrupt' && command.id !== row.start.id)) {
      const response = reply.data
      transaction(({ executions }) => {
        executions.recordReceipt({
          id: newId(), commandId: command.id, executionId: row.execution.id, generation: peer.generation,
          sourceKey: command.id + '-reply', receivedAt: clock(), accepted: response.ok,
          evidenceJson: JSON.stringify(response.ok ? { disposition: 'accepted' } : { code: response.code }),
        })
        executions.markCommand(command.id, response.ok ? 'accepted' : 'rejected', 'sending')
      })
      if (!response.ok && command.phase === 'sending') {
        // A refusal to interrupt can race with a normal result. Keep accepting correlated evidence.
        uncertain(row, response.code)
      }
    }
  }

  async function inspect(row: TaskRecord) {
    const peer = connection()
    if (!peer || !row.start.generation || !isInspectableExecutionState(row.execution.state)) return
    const command = {
      ...envelope, command: 'inspect', generation: peer.generation, command_id: newId(),
      execution_id: row.execution.id, revision: row.execution.revision, previous_generation: row.start.generation,
    } as const
    lastInspection = { executionId: row.execution.id, generation: peer.generation, at: clock() }
    const reply = parseWorkerResponse(await peer.inspect(command), command)
    if (!peer.isCurrent()) return
    if (!reply?.ok || reply.command !== 'inspect' || peer.generation !== row.start.generation) {
      uncertain(row, peer.generation !== row.start.generation ? 'identity_unconfirmed' : 'connection_lost')
      return
    }
    applyRun(row, row.start.id, peer.generation, command.command_id, reply.run)
  }

  function requestStop(tx: LocalTransaction, row: TaskRecord, reason: 'shutdown' | 'timeout') {
    transitionExecution(tx, row, { state: 'Interrupting', now: clock(), eventId: newId(), commandId: newId(), reason })
  }

  async function schedule(session: LocalSession) {
    const peer = connection()
    if (!peer) return
    const result = transaction(tx => {
      const now = clock()
      // Defensive reclaim only touches leases whose execution already left the holding states.
      reclaimOrphanedSlots(tx, now)
      const planned: PlannedAction[] = []
      const stopped: string[] = []
      for (const row of tx.tasks.occupied(occupiedExecutionStates)) {
        if (holdsSlots(row.execution.state)) renewSlots(tx, row.execution.id, now, now + defaultLeaseTtlMs)
        if (row.execution.state === 'Preparing' && row.start.phase === 'claimed') {
          transitionExecution(tx, row, { state: 'Queued', now, eventId: newId() })
          continue
        }
        if (!isInspectableExecutionState(row.execution.state)) continue
        const inspection = lastInspection?.generation === peer.generation && lastInspection.executionId === row.execution.id
          ? lastInspection : undefined
        if (row.execution.state === 'Unknown') {
          if (!inspection) planned.push({ row, reconcile: true })
          continue
        }
        if (row.start.generation !== peer.generation) {
          planned.push({ row, reconcile: true })
          continue
        }
        const { execution } = row
        if (execution.state === 'Starting' || execution.state === 'Running') {
          if (closing || (execution.deadlineAt !== null && execution.deadlineAt <= now)) {
            requestStop(tx, row, closing ? 'shutdown' : 'timeout')
            stopped.push(execution.id)
            continue
          }
          const startedTooLongAgo = row.start.sentAt !== null && now - row.start.sentAt >= startAcknowledgementMs
          if (execution.state === 'Starting' && startedTooLongAgo &&
              (!inspection || now - inspection.at >= 2000)) {
            planned.push({ row, reconcile: true })
          }
          continue
        }
        const stop = tx.executions.interrupt(execution.id)
        if (execution.state === 'Interrupting') stopped.push(execution.id)
        if (execution.state === 'Interrupting' && stop?.phase === 'pending') {
          const reason = execution.stopReason === 'timeout' || execution.stopReason === 'shutdown' ? execution.stopReason : 'user_request'
          tx.executions.markCommand(stop.id, 'sending', 'pending', { generation: peer.generation, now })
          planned.push({ row, command: { ...envelope, command: 'interrupt', reason, generation: peer.generation,
            command_id: stop.id, execution_id: execution.id, revision: stop.revision } as const })
          continue
        }
        if (execution.stopRequestedAt !== null && now - execution.stopRequestedAt >= stopGraceMs) {
          planned.push({ row, reconcile: true })
        }
      }
      return { planned, stopped }
    })
    for (const executionId of new Set(result?.stopped ?? [])) {
      denyPendingApprovalsFor(executionId, 'execution_stopped')
    }
    for (const action of result?.planned ?? []) {
      if (action.command) {
        try {
          peer.send(action.command)
        } catch {
          uncertain(action.row, 'connection_lost')
        }
      } else if (action.reconcile) {
        await inspect(action.row)
        if (action.row.execution.state === 'Interrupting') uncertain(action.row, 'stop_unconfirmed')
      }
    }
    if (!closing) {
      // The scheduler enforces the system / workspace / engine slots and fills every free slot.
      await queue.dispatchNext(session, { ...peer, isCurrent: () => !closing && peer.isCurrent() })
    }
  }

  function resolveApproval(
    approvalId: string, decision: 'approve' | 'reject', reasonOverride?: ToolPolicyReasonCode,
  ): boolean {
    const entry = [...pendingApprovals.values()].find(candidate => candidate.approvalId === approvalId)
    if (!entry) return false
    const reasonCode: ToolPolicyReasonCode = reasonOverride ??
      (decision === 'approve' ? 'approval_granted' : 'approval_rejected')
    return settlePendingApproval(entry, {
      decision: decision === 'approve' ? 'allow' : 'deny', reasonCode,
      toolName: entry.toolName, argumentsHash: entry.argumentsHash, argumentSummary: entry.argumentSummary,
    })
  }

  return {
    receive, inspect, resolveApproval,
    stageCandidate(executionId: string, text: string, digest: string) {
      stage(executionId, text, digest)
    },
    tick(session: LocalSession) {
      expireToolApprovals()
      pending ??= schedule(session).finally(() => { pending = undefined })
      return pending
    },
    disconnect() {
      for (const entry of [...pendingApprovals.values()]) {
        finalizePendingApproval(entry, 'worker_disconnected', { quiet: true, approvalStatus: 'Invalidated' })
      }
      toolOutcomes.clear()
      transaction(tx => {
        const now = clock()
        for (const row of tx.tasks.occupied(occupiedExecutionStates)) {
          if (!isInspectableExecutionState(row.execution.state) || row.execution.state === 'Unknown') continue
          const current = tx.tasks.execution(row.execution.id)
          if (current?.execution.revision === row.execution.revision && current.execution.state !== 'Unknown') {
            transitionExecution(tx, current, { state: 'Unknown', now, eventId: newId(), errorCode: 'connection_lost' })
          }
        }
      })
    },
    beginShutdown() { closing = true },
    get hasActiveRun() {
      const rows = transaction(({ tasks }) => tasks.occupied(occupiedExecutionStates))
      return rows.some(row => ['Starting', 'Running', 'Interrupting'].includes(row.execution.state))
    },
  }
}

export type ExecutionControl = ReturnType<typeof createExecutionControl>
