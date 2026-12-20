// Reconciliation module: stop deadlines, scheduling, inspection, disconnects and graceful shutdown.
import { parseWorkerResponse, type WorkerCommand } from '@mofang/contracts/internal'
import type { LocalSession } from '../identity/local-identity.js'
import type { LocalTransaction } from '../dependencies.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import type { ExecutionControlDependencies } from './control-support.js'
import type { EvidenceIngestion } from './evidence-ingestion.js'
import { defaultLeaseTtlMs, reclaimOrphanedSlots, renewSlots } from './lease.js'
import {
  holdsSlots, isInspectableExecutionState, isLiveExecutionState, occupiedExecutionStates,
} from './state-machine.js'
import type { ToolApproval } from './tool-approval.js'
import { transitionExecution } from './transition.js'

type ReconciliationDeps = Pick<ExecutionControlDependencies,
  'transaction' | 'clock' | 'newId' | 'queue' | 'connection'>

type PlannedAction = {
  row: TaskRecord
  command?: Extract<WorkerCommand, { command: 'interrupt' }>
  reconcile?: boolean
}

const startAcknowledgementMs = 15_000
const stopGraceMs = 8_000
const envelope = { kind: 'worker.command', version: 1 } as const

export function createReconciliation(
  deps: ReconciliationDeps, toolApproval: ToolApproval, evidence: EvidenceIngestion,
) {
  const { transaction, clock, newId, queue, connection } = deps
  let pending: Promise<void> | undefined
  let closing = false
  let lastInspection: { executionId: string; generation: string; at: number } | undefined

  function requestStop(tx: LocalTransaction, row: TaskRecord, reason: 'shutdown' | 'timeout') {
    transitionExecution(tx, row, { state: 'Interrupting', now: clock(), eventId: newId(), commandId: newId(), reason })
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
      evidence.uncertain(row, peer.generation !== row.start.generation ? 'identity_unconfirmed' : 'connection_lost')
      return
    }
    evidence.applyRun(row, row.start.id, peer.generation, command.command_id, reply.run)
  }

  async function schedule(session: LocalSession) {
    const peer = connection()
    if (!peer) return
    const result = transaction(tx => {
      const now = clock()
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
        if (isLiveExecutionState(execution.state)) {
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
          const reason = execution.stopReason === 'timeout' || execution.stopReason === 'shutdown'
            ? execution.stopReason : 'user_request'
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
      toolApproval.denyPendingApprovalsFor(executionId, 'execution_stopped')
    }
    for (const action of result?.planned ?? []) {
      if (action.command) {
        try {
          peer.send(action.command)
        } catch {
          evidence.uncertain(action.row, 'connection_lost')
        }
      } else if (action.reconcile) {
        await inspect(action.row)
        if (action.row.execution.state === 'Interrupting') evidence.uncertain(action.row, 'stop_unconfirmed')
      }
    }
    if (!closing) {
      await queue.dispatchNext(session, { ...peer, isCurrent: () => !closing && peer.isCurrent() })
    }
  }

  function tick(session: LocalSession) {
    pending ??= schedule(session).finally(() => { pending = undefined })
    return pending
  }

  function disconnect() {
    evidence.flushProgress()
    toolApproval.invalidatePendingOnDisconnect()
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
  }

  function beginShutdown() {
    closing = true
  }

  return {
    tick, inspect, disconnect, beginShutdown,
    get hasActiveRun() {
      const rows = transaction(({ tasks }) => tasks.occupied(occupiedExecutionStates))
      return rows.some(row => isLiveExecutionState(row.execution.state) || row.execution.state === 'Interrupting')
    },
  }
}

export type Reconciliation = ReturnType<typeof createReconciliation>
