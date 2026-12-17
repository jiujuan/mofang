// Runtime diagnostics query: projects authorized, sanitized startup/error summaries from already recorded facts.
import {
  failurePhaseSchema, runtimeDiagnosticCodeSchema,
  type RuntimeDiagnosticEntry, type RuntimeDiagnosticError, type RuntimeDiagnosticsResult,
  type RuntimeDiagnosticSelector,
} from '@mofang/contracts/public'
import { piTaskSpecSchema } from '@mofang/contracts/internal'
import type { LocalTransaction } from '../dependencies.js'
import { mapStoredEvent } from '../events/index.js'
import type { StoredEventRecord } from '../events/event-repo.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { PlatformError } from './platform-error.js'
import { createTaskAcceptance, type TaskAcceptanceDeps } from './task-acceptance.js'

// Only these event types carry classification facts; assistant deltas and delivery bodies are never parsed here.
const diagnosticEventTypes = new Set([
  'task.accepted', 'execution.state_changed', 'task.retried', 'runtime.finished', 'runtime.failed',
])
const startedStates = new Set(['Running', 'Finalizing', 'Succeeded', 'Failed', 'Interrupted', 'TimedOut'])
const restrictedCodes = new Set(['MODEL_ACCESS_RESTRICTED', 'CAPABILITY_REQUIRED', 'CONTEXT_LIMIT_EXCEEDED'])
const retryableCodes = new Set([
  'PLATFORM_UNAVAILABLE', 'PLATFORM_TIMEOUT', 'MODEL_ACCESS_RESTRICTED', 'INTERNAL_ERROR',
  'INPUT_REF_UNAVAILABLE', 'ARTIFACT_UNAVAILABLE', 'SOURCE_UNAVAILABLE',
])

function iso(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : new Date(value).toISOString()
}

function classifyCode(value: string | null | undefined): RuntimeDiagnosticError['code'] {
  const parsed = runtimeDiagnosticCodeSchema.safeParse(value)
  return parsed.success ? parsed.data : 'INTERNAL_ERROR'
}

export function createRuntimeDiagnostics(deps: TaskAcceptanceDeps) {
  const { transaction } = deps
  const { ownedTask } = createTaskAcceptance(deps)

  // Diagnostics are an Admin capability even though the queried tasks belong to the same local account.
  function forDiagnostics<Result>(session: LocalSession, run: (tx: LocalTransaction, actorId: string) =>
    Result & (Result extends PromiseLike<unknown> ? never : unknown),
  ) {
    return transaction<Result>(tx => {
      const actor = requireLocalActor(tx.identity.account(), session, 'runtime.manage')
      return run(tx, actor.actorId)
    })
  }

  function project(tx: LocalTransaction, row: TaskRecord, event?: StoredEventRecord): RuntimeDiagnosticEntry {
    const executionId = row.execution.id
    const frames = tx.tasks.allEventRecords(row.session.id)
      .filter(record => record.executionId === executionId && diagnosticEventTypes.has(record.eventType))
      .map(record => mapStoredEvent(record, row.task.id))
      .filter((frame): frame is NonNullable<typeof frame> => frame !== undefined)
    const failureFrame = (event
      ? frames.find(frame => frame.event.event_id === event.id)
      : undefined) ?? frames.find(frame => frame.event.event_type === 'runtime.failed')
    const evidence = tx.tasks.diagnosticEvidence(executionId)

    let runtime: 'pi' | 'codex' | undefined
    try {
      const spec = piTaskSpecSchema.safeParse(JSON.parse(row.specJson))
      if (spec.success) runtime = spec.data.binding.runtime
    } catch {
      runtime = undefined
    }
    runtime ??= tx.context.bindings(executionId)[0]?.runtime
    if (!runtime) throw new PlatformError('INTERNAL_ERROR')

    const started = frames.find(frame => frame.event.event_type === 'execution.state_changed'
      && startedStates.has(frame.event.payload.execution_state))
      ?? frames.find(frame => frame.event.event_type === 'runtime.finished')
    const acceptedReceipt = evidence.receipts.find(receipt => receipt.accepted === true)
    const acceptedEvent = frames.find(frame => frame.event.event_type === 'task.accepted')
    const startupStage = started ? 'runtime_started'
      : acceptedReceipt || evidence.command?.phase === 'accepted' ? 'command_accepted'
        : evidence.command?.sentAt !== null && evidence.command?.sentAt !== undefined ? 'command_sent'
          : evidence.command ? 'command_queued' : 'not_started'
    const startupAt = startupStage === 'runtime_started'
      ? (started?.event.occurred_at ?? failureFrame?.event.occurred_at ?? null)
      : startupStage === 'command_accepted' ? iso(acceptedReceipt?.receivedAt)
        : startupStage === 'command_sent' ? iso(evidence.command?.sentAt)
          : startupStage === 'command_queued' ? (acceptedEvent?.event.occurred_at ?? iso(evidence.command?.createdAt))
            : null

    const storedPhase = failurePhaseSchema.safeParse(row.execution.failurePhase)
    const error: RuntimeDiagnosticError | null = failureFrame && failureFrame.event.event_type === 'runtime.failed'
      ? {
        code: classifyCode(failureFrame.event.payload.code),
        failure_phase: failureFrame.event.payload.failure_phase,
        event_diagnostic_id: failureFrame.event.payload.diagnostic_id,
        occurrence_at: failureFrame.event.occurred_at,
      }
      : row.execution.state === 'Failed' || row.execution.errorCode !== null
        ? {
          code: classifyCode(row.execution.errorCode),
          failure_phase: storedPhase.success ? storedPhase.data : null,
          event_diagnostic_id: null,
          occurrence_at: iso(row.execution.runtimeEndedAt ?? row.task.updatedAt),
        }
        : null
    const code = error?.code
    return {
      diagnostic_id: row.task.diagnosticId,
      task_id: row.task.id,
      execution_id: executionId,
      turn_id: row.turn.id,
      attempt_no: row.execution.attemptNo,
      runtime,
      startup_stage: startupStage,
      startup_at: startupAt,
      error,
      hints: {
        retryable: code !== undefined && retryableCodes.has(code),
        restricted: code !== undefined && restrictedCodes.has(code),
      },
      occurred_at: error?.occurrence_at ?? new Date(row.task.updatedAt).toISOString(),
    }
  }

  return {
    runtimeDiagnostics(session: LocalSession, input: RuntimeDiagnosticSelector): RuntimeDiagnosticsResult {
      return forDiagnostics(session, (tx, actorId) => {
        const candidates: { row: TaskRecord; event?: StoredEventRecord }[] = []
        if (input.diagnostic_id !== undefined) {
          for (const match of tx.tasks.diagnosticEvents(actorId, input.diagnostic_id)) {
            ownedTask(tx, actorId, match.taskId)
            const row = tx.tasks.execution(match.executionId)
            if (!row) throw new PlatformError('INTERNAL_ERROR')
            candidates.push({ row, event: match.event })
          }
          for (const row of tx.tasks.findOwnedByDiagnostic(actorId, input.diagnostic_id)) {
            ownedTask(tx, actorId, row.task.id)
            candidates.push({ row })
          }
          // A diagnostics id for another task, space or installation never reveals whether it exists.
          if (!candidates.length) throw new PlatformError('RESOURCE_NOT_FOUND')
        } else {
          if (session.instanceId !== input.instance_id) throw new PlatformError('RESOURCE_NOT_FOUND')
          for (const row of tx.tasks.listRecentOwned(actorId, undefined, 50)) {
            ownedTask(tx, actorId, row.task.id)
            candidates.push({ row })
          }
        }
        const seen = new Set<string>()
        const entries: RuntimeDiagnosticEntry[] = []
        for (const candidate of candidates) {
          const executionId = candidate.row.execution.id
          if (seen.has(executionId)) continue
          seen.add(executionId)
          entries.push(project(tx, candidate.row, candidate.event))
        }
        entries.sort((left, right) => right.occurred_at.localeCompare(left.occurred_at))
        return { entries: entries.slice(0, 50) }
      })
    },
  }
}
