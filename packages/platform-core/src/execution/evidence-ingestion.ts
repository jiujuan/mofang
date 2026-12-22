// Evidence ingestion module: dispatches worker messages by kind, batches progress and applies run evidence.
import {
  workerProgressSchema, workerReportSchema, workerResponseSchema,
  workerToolEventSchema, workerToolRequestSchema, workerToolResultSchema,
  type WorkerProgress, type WorkerRunState,
} from '@mofang/contracts/internal'
import { bindExecutionSession } from '../context/context-repo.js'
import type { ContentEvent, TurnWorkspaceRecord, TurnWorkspaceStatus } from '../dependencies.js'
import { executionAnswerContent } from '../events/event-service.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { recordAssistantMessage } from '../tasks/turn-transition.js'
import { buildOutcomeNotice, type OutcomeNoticeState } from './outcome-notice.js'
import { runtimeOf, type ExecutionControlDependencies } from './control-support.js'
import { isInspectableExecutionState, isLiveExecutionState } from './state-machine.js'
import type { ToolApproval } from './tool-approval.js'
import { transitionExecution, type TaskTransition } from './transition.js'
import { workspaceErrorCode } from './workspace-provider.js'

const progressWindowMs = 30
const progressBufferLimit = 16

type EvidenceDeps = Pick<ExecutionControlDependencies,
  'transaction' | 'clock' | 'newId' | 'hash' | 'connection' | 'stage' | 'workspaceProvider' | 'workspaceChangeSealing'>

const settledTurnWorkspaceStatuses = new Set(['sealed', 'restored', 'cleaned'])

interface BufferedProgress {
  generation: string
  executionId: string
  commandId: string
  revision: number
  event: ContentEvent
}

export function createEvidenceIngestion(deps: EvidenceDeps, toolApproval: ToolApproval) {
  const { transaction, clock, newId, hash, connection, stage, workspaceProvider, workspaceChangeSealing } = deps
  let progressBuffer: BufferedProgress[] = []
  let progressWindowStartedAt = 0
  const pendingFinalizations = new Set<Promise<void>>()

  function trackFinalization(promise: Promise<void>) {
    pendingFinalizations.add(promise)
    void promise.finally(() => { pendingFinalizations.delete(promise) })
  }

  // Waits for turn sealing/restoring I/O to commit its status before the next reconciliation pass.
  async function settle() {
    while (pendingFinalizations.size > 0) {
      await Promise.allSettled([...pendingFinalizations])
    }
  }

  // Seals a normal turn's immutable data or restores the pre-turn baseline after a failed or
  // interrupted turn. File I/O runs outside the database transaction and commits only its status.
  function finalizeTurn(executionId: string, action: 'seal' | 'restore', row: TurnWorkspaceRecord) {
    if (!workspaceProvider) return
    const promise = (async () => {
      let status: TurnWorkspaceStatus = action === 'seal' ? 'sealed' : 'restored'
      let sealedRef: string | null = null
      let sealedDigest: string | null = null
      let errorCode: string | null = null
      try {
        if (action === 'seal') {
          const sealed = await workspaceProvider.sealTurn({
            taskId: row.taskId, executionId, baselineRef: row.baselineRef,
          })
          sealedRef = sealed.manifestRef
          sealedDigest = sealed.manifestDigest
          if (workspaceChangeSealing) {
            try {
              await workspaceChangeSealing.recordSealed({
                executionId, manifestRef: sealed.manifestRef,
                manifestDigest: sealed.manifestDigest, summary: sealed.summary,
              })
            } catch {
              // Sealing evidence is queryable independently; a failed projection must not mark the turn unknown.
            }
          }
        } else {
          await workspaceProvider.restoreTurn({
            taskId: row.taskId, executionId, baselineRef: row.baselineRef,
          })
        }
      } catch (error) {
        // An unknown workspace state keeps the copy and blocks later turns, apply and cleanup.
        status = 'unknown'
        errorCode = workspaceErrorCode(error)
      }
      try {
        transaction(tx => {
          const current = tx.turnWorkspaces.find(executionId)
          if (!current || current.status !== 'prepared') return
          const now = clock()
          tx.turnWorkspaces.update(executionId, {
            status, ...(sealedRef !== null ? { sealedRef } : {}),
            ...(sealedDigest !== null ? { sealedDigest } : {}),
            ...(errorCode !== null ? { errorCode } : {}), updatedAt: now,
            settledAt: status === 'unknown' ? null : now,
          })
        })
      } catch {
        // The execution evidence is already durable; reconciliation will surface the stale status.
      }
    })()
    trackFinalization(promise)
  }

  function markTurnWorkspaceUnknown(executionId: string, code: string) {
    transaction(tx => {
      const current = tx.turnWorkspaces.find(executionId)
      if (!current || settledTurnWorkspaceStatuses.has(current.status) || current.status === 'unknown') return
      tx.turnWorkspaces.update(executionId, {
        status: 'unknown', errorCode: code, updatedAt: clock(), settledAt: null,
      })
    })
  }

  // Progress is best-effort and windowed: several deltas share one write transaction, while every
  // other boundary (other messages, tick, approval, disconnect, shutdown) flushes in arrival order.
  function flushProgress() {
    if (progressBuffer.length === 0) return
    const batch = progressBuffer
    progressBuffer = []
    transaction(({ tasks, events }) => {
      for (const item of batch) {
        const row = tasks.execution(item.executionId)
        if (!row || row.start.id !== item.commandId ||
            row.start.generation !== item.generation || row.start.revision !== item.revision ||
            !isLiveExecutionState(row.execution.state)) continue
        events.appendContent(row, item.event)
      }
    })
  }

  function enqueueProgress(progress: WorkerProgress) {
    const peer = connection()
    if (!peer || progress.generation !== peer.generation) return
    const now = clock()
    if (progressBuffer.length > 0 && now - progressWindowStartedAt >= progressWindowMs) flushProgress()
    if (progressBuffer.length === 0) progressWindowStartedAt = now
    const occurredAt = Date.parse(progress.occurred_at)
    const common = {
      generation: progress.generation, executionId: progress.execution_id,
      commandId: progress.command_id, revision: progress.revision,
    }
    // Boundaries advance the session sequence without changing task_revision, just like deltas.
    const event: ContentEvent = progress.phase === 'start' || progress.phase === 'end'
      ? {
        id: newId(), type: progress.phase === 'start' ? 'assistant.message.start' : 'assistant.message.end',
        payloadJson: JSON.stringify({ message_id: progress.message_id, channel: progress.channel }),
        sourceKey: progress.source_key,
        occurredAt: Number.isFinite(occurredAt) ? occurredAt : now, now,
      }
      : {
        id: newId(), type: progress.channel === 'thinking' ? 'assistant.thinking' : 'assistant.answer',
        payloadJson: JSON.stringify({
          delta: progress.delta, ...(progress.message_id ? { message_id: progress.message_id } : {}),
        }),
        sourceKey: progress.source_key,
        occurredAt: Number.isFinite(occurredAt) ? occurredAt : now, now,
      }
    progressBuffer.push({ ...common, event })
    if (progressBuffer.length >= progressBufferLimit) flushProgress()
  }

  function receive(raw: unknown) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return
    const kind = (raw as { kind?: unknown }).kind
    if (kind === 'worker.progress') {
      const progress = workerProgressSchema.safeParse(raw)
      if (progress.success) enqueueProgress(progress.data)
      return
    }
    flushProgress()
    switch (kind) {
      case 'worker.tool_request': {
        const parsed = workerToolRequestSchema.safeParse(raw)
        if (parsed.success) toolApproval.handleToolRequest(parsed.data)
        return
      }
      case 'worker.tool_event': {
        const parsed = workerToolEventSchema.safeParse(raw)
        if (parsed.success) toolApproval.handleToolEvent(parsed.data)
        return
      }
      case 'worker.tool_result': {
        const parsed = workerToolResultSchema.safeParse(raw)
        if (parsed.success) toolApproval.handleWorkerResult(parsed.data)
        return
      }
      case 'worker.report': {
        const report = workerReportSchema.safeParse(raw)
        if (!report.success) return
        const peer = connection()
        if (!peer || report.data.generation !== peer.generation) return
        const message = report.data
        const source = findSource(message)
        if (!source) return
        applyRun(source.row, source.command.id, peer.generation, message.source_key, message.run,
          message.native_session_id)
        return
      }
      case 'worker.response': {
        const reply = workerResponseSchema.safeParse(raw)
        if (!reply.success) return
        const peer = connection()
        if (!peer || !('execution_id' in reply.data) || reply.data.generation !== peer.generation) return
        const message = reply.data
        const source = findSource(message)
        if (!source) return
        const { row, command } = source
        if (!(reply.data.command === 'start' && command.id === row.start.id ||
            reply.data.command === 'interrupt' && command.id !== row.start.id)) return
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
        return
      }
      default:
        return
    }
  }

  function findSource(message: { execution_id: string; command_id: string; generation: string; revision: number }) {
    const peer = connection()
    if (!peer) return undefined
    return transaction(({ tasks, executions }) => {
      const row = tasks.execution(message.execution_id)
      if (!row || !isInspectableExecutionState(row.execution.state)) return undefined
      const command = row.start.id === message.command_id ? row.start : executions.interrupt(row.execution.id)
      if (command?.id === message.command_id && command.generation === peer.generation &&
          command.revision === message.revision) {
        return { row, command }
      }
      return undefined
    })
  }

  function uncertain(row: TaskRecord, code: string) {
    transaction(tx => {
      const current = tx.tasks.execution(row.execution.id)
      if (current?.execution.revision === row.execution.revision && current.execution.state !== 'Unknown') {
        transitionExecution(tx, current, { state: 'Unknown', now: clock(), eventId: newId(), errorCode: code })
      }
      const turnWorkspace = tx.turnWorkspaces.find(row.execution.id)
      if (turnWorkspace && !settledTurnWorkspaceStatuses.has(turnWorkspace.status) &&
          turnWorkspace.status !== 'unknown') {
        tx.turnWorkspaces.update(row.execution.id, {
          status: 'unknown', errorCode: code, updatedAt: clock(), settledAt: null,
        })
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
    let appliedState: TaskTransition['state'] | undefined
    let turnWorkspace: TurnWorkspaceRecord | undefined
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
        try {
          bindExecutionSession(tx, {
            executionId: execution.id, runtime: runtimeOf(row), nativeSessionId, now, newId,
          })
        } catch {
          // A binding conflict must not discard recorded evidence or block the state transition.
        }
      }
      if (transition) {
        transitionExecution(tx, current, transition)
        appliedState = transition.state
        turnWorkspace = tx.turnWorkspaces.find(execution.id)
      }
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
    if (turnWorkspace && appliedState) {
      if (appliedState === 'Finalizing') {
        finalizeTurn(execution.id, 'seal', turnWorkspace)
      } else if (appliedState === 'Failed' || appliedState === 'Interrupted' || appliedState === 'TimedOut') {
        finalizeTurn(execution.id, 'restore', turnWorkspace)
      } else if (appliedState === 'Unknown') {
        markTurnWorkspaceUnknown(execution.id, transition?.state === 'Unknown' ? transition.errorCode : 'connection_lost')
      }
    }
    if (run.state === 'finished' || run.state === 'unknown') {
      toolApproval.denyPendingApprovalsFor(execution.id, 'execution_stopped')
    }
  }

  return { receive, flushProgress, applyRun, uncertain, settle }
}

export type EvidenceIngestion = ReturnType<typeof createEvidenceIngestion>
