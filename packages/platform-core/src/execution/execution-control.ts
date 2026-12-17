// Execution control: consumes worker evidence, drives state transitions, timeouts and reconciliation.
import {
  parseWorkerResponse, piTaskSpecSchema, workerProgressSchema, workerReportSchema, workerResponseSchema, type WorkerCommand,
  type WorkerProgress, type WorkerRunState,
} from '@mofang/contracts/internal'
import type { WorkspaceDependencies } from '../application/workspaces.js'
import { bindExecutionSession } from '../context/context-repo.js'
import type { LocalTransaction } from '../dependencies.js'
import type { LocalSession } from '../identity/local-identity.js'
import type { TaskRecord, TaskTransition } from '../tasks/task-repo.js'
import { defaultLeaseTtlMs, reclaimOrphanedSlots, renewSlots } from './lease.js'
import { buildOutcomeNotice, type OutcomeNoticeState } from './outcome-notice.js'
import { holdsSlots, isInspectableExecutionState } from './state-machine.js'
import type { createScheduler } from './scheduler.js'

interface WorkerConnection {
  generation: string
  isCurrent(): boolean
  send(command: WorkerCommand): void
  inspect(command: Extract<WorkerCommand, { command: 'inspect' }>): Promise<unknown>
}

interface ExecutionDependencies extends WorkspaceDependencies {
  queue: ReturnType<typeof createScheduler>
  connection(): WorkerConnection | undefined
  stage(executionId: string, text: string, digest: string): void
}

const startAcknowledgementMs = 15_000
const stopGraceMs = 8_000
const envelope = { kind: 'worker.command', version: 1 } as const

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

export function createExecutionControl({ transaction, clock, newId, hash, queue, connection, stage }: ExecutionDependencies) {
  let pending: Promise<void> | undefined
  let closing = false
  let lastInspection: { executionId: string; generation: string; at: number } | undefined

  function uncertain(row: TaskRecord, code: string) {
    transaction(({ tasks }) => {
      const current = tasks.execution(row.execution.id)
      if (current?.execution.revision === row.execution.revision && current.execution.state !== 'Unknown') {
        tasks.change(current, { state: 'Unknown', now: clock(), eventId: newId(), errorCode: code })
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
      const interrupt = transaction(({ tasks }) => tasks.interrupt(execution.id))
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
      const { tasks } = tx
      const current = tasks.execution(execution.id)
      if (current?.execution.revision !== execution.revision) return
      const saved = tasks.recordReceipt({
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
      if (transition) tasks.change(current, transition)
      if (finalMessage !== undefined) {
        tasks.recordAssistantMessage({
          id: newId(), sessionId: current.session.id, turnId: current.turn.id,
          turnNo: current.turn.turnNo, content: finalMessage, createdAt: now,
        })
      } else if (notice) {
        tasks.recordAssistantMessage({
          id: newId(), sessionId: current.session.id, turnId: current.turn.id, turnNo: current.turn.turnNo,
          kind: 'outcome_notice', createdAt: now,
          content: buildOutcomeNotice({ ...notice, partialAnswer: tasks.executionAnswerContent(execution.id) }),
        })
      }
      if (run.state === 'finished') {
        tasks.markCommand(current.start.id, 'settled', current.start.phase)
        const interrupt = tasks.interrupt(execution.id)
        if (interrupt) tasks.markCommand(interrupt.id, 'settled', interrupt.phase)
      }
    })
  }

  function recordProgress(progress: WorkerProgress) {
    const peer = connection()
    if (!peer || progress.generation !== peer.generation) return
    const now = clock()
    const occurredAt = Date.parse(progress.occurred_at)
    transaction(({ tasks }) => {
      const row = tasks.execution(progress.execution_id)
      if (!row || row.start.id !== progress.command_id ||
          row.start.generation !== peer.generation || row.start.revision !== progress.revision ||
          !['Starting', 'Running'].includes(row.execution.state)) return
      tasks.appendContent(row, {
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
    const peer = connection()
    if (!peer) return
    const report = workerReportSchema.safeParse(raw)
    const reply = workerResponseSchema.safeParse(raw)
    const message = report.data ?? reply.data
    if (!message || !('execution_id' in message) || message.generation !== peer.generation) return
    const source = transaction(({ tasks }) => {
      const row = tasks.execution(message.execution_id)
      if (!row || !isInspectableExecutionState(row.execution.state)) return
      const command = row.start.id === message.command_id ? row.start : tasks.interrupt(row.execution.id)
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
      transaction(({ tasks }) => {
        tasks.recordReceipt({
          id: newId(), commandId: command.id, executionId: row.execution.id, generation: peer.generation,
          sourceKey: command.id + '-reply', receivedAt: clock(), accepted: response.ok,
          evidenceJson: JSON.stringify(response.ok ? { disposition: 'accepted' } : { code: response.code }),
        })
        tasks.markCommand(command.id, response.ok ? 'accepted' : 'rejected', 'sending')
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
    tx.tasks.change(row, { state: 'Interrupting', now: clock(), eventId: newId(), commandId: newId(), reason })
  }

  async function schedule(session: LocalSession) {
    const peer = connection()
    if (!peer) return
    const actions = transaction(tx => {
      const now = clock()
      // Defensive reclaim only touches leases whose execution already left the holding states.
      reclaimOrphanedSlots(tx, now)
      const planned: PlannedAction[] = []
      for (const row of tx.tasks.occupied()) {
        if (holdsSlots(row.execution.state)) renewSlots(tx, row.execution.id, now, now + defaultLeaseTtlMs)
        if (row.execution.state === 'Preparing' && row.start.phase === 'claimed') {
          tx.tasks.change(row, { state: 'Queued', now, eventId: newId() })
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
            continue
          }
          const startedTooLongAgo = row.start.sentAt !== null && now - row.start.sentAt >= startAcknowledgementMs
          if (execution.state === 'Starting' && startedTooLongAgo &&
              (!inspection || now - inspection.at >= 2000)) {
            planned.push({ row, reconcile: true })
          }
          continue
        }
        const stop = tx.tasks.interrupt(execution.id)
        if (execution.state === 'Interrupting' && stop?.phase === 'pending') {
          const reason = execution.stopReason === 'timeout' || execution.stopReason === 'shutdown' ? execution.stopReason : 'user_request'
          tx.tasks.markCommand(stop.id, 'sending', 'pending', { generation: peer.generation, now })
          planned.push({ row, command: { ...envelope, command: 'interrupt', reason, generation: peer.generation,
            command_id: stop.id, execution_id: execution.id, revision: stop.revision } as const })
          continue
        }
        if (execution.stopRequestedAt !== null && now - execution.stopRequestedAt >= stopGraceMs) {
          planned.push({ row, reconcile: true })
        }
      }
      return planned
    })
    for (const action of actions ?? []) {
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

  return {
    receive, inspect,
    stageCandidate(executionId: string, text: string, digest: string) {
      stage(executionId, text, digest)
    },
    tick(session: LocalSession) {
      pending ??= schedule(session).finally(() => { pending = undefined })
      return pending
    },
    disconnect() {
      transaction(({ tasks }) => {
        const now = clock()
        for (const row of tasks.occupied()) {
          if (!isInspectableExecutionState(row.execution.state) || row.execution.state === 'Unknown') continue
          const current = tasks.execution(row.execution.id)
          if (current?.execution.revision === row.execution.revision && current.execution.state !== 'Unknown') {
            tasks.change(current, { state: 'Unknown', now, eventId: newId(), errorCode: 'connection_lost' })
          }
        }
      })
    },
    beginShutdown() { closing = true },
    get hasActiveRun() {
      const rows = transaction(({ tasks }) => tasks.occupied())
      return rows.some(row => ['Starting', 'Running', 'Interrupting'].includes(row.execution.state))
    },
  }
}

export type ExecutionControl = ReturnType<typeof createExecutionControl>
