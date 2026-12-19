import {
  defaultApprovalDeadlineMs, piTaskSpecSchema, toolPolicySnapshotSchema, workerCommandSchema,
  type ToolPolicySnapshot, type WorkerCommand,
} from '@mofang/contracts/internal'
import type { QueueWait } from '@mofang/contracts/public'
import { ModelAccessError, type PiCatalog } from '../application/pi-catalog.js'
import { PlatformError } from '../application/platform-error.js'
import type { WorkspaceDependencies } from '../application/workspaces.js'
import { authorizeTaskContext } from '../context/context-authorization.js'
import { loadTurnContextView } from '../context/context-repo.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { acquireSlots, defaultLeaseTtlMs, type SlotLimits } from './lease.js'

type StartCommand = Extract<WorkerCommand, { command: 'start' }>

export interface StartReceiver {
  generation: string
  isCurrent(): boolean
  send(command: StartCommand): void
}

export interface SchedulerDeps extends WorkspaceDependencies {
  catalog: Pick<PiCatalog, 'preparePinnedBinding'>
  limits?: SlotLimits
  leaseTtlMs?: number
  approvalDeadlineMs?: number
}

function cooldown(error: unknown): QueueWait | undefined {
  if (!(error instanceof ModelAccessError) || error.access.state === 'available') return
  const { reason, scope, cooldown_until } = error.access
  if ((reason === 'rate_limited' || reason === 'quota_exhausted') && cooldown_until) return { reason, scope, cooldown_until }
}

function engineOf(row: TaskRecord): string {
  try {
    const parsed = piTaskSpecSchema.safeParse(JSON.parse(row.specJson))
    if (parsed.success) return parsed.data.binding.runtime
  } catch {
    // Malformed specs fail preparation after the claim and release their slots.
  }
  return 'pi'
}

function specOf(row: TaskRecord) {
  try {
    return piTaskSpecSchema.safeParse(JSON.parse(row.specJson))
  } catch {
    return undefined
  }
}

export function createScheduler({
  transaction, clock, newId, hash, catalog, limits, leaseTtlMs = defaultLeaseTtlMs,
  approvalDeadlineMs = defaultApprovalDeadlineMs,
}: SchedulerDeps) {
  return {
    // Claims queued executions in FIFO order and fills every available system / workspace /
    // engine slot. A full workspace is skipped so another workspace can continue (WS-007).
    async dispatchNext(session: LocalSession, receiver: StartReceiver): Promise<StartCommand | undefined> {
      let after: TaskRecord | undefined
      let last: StartCommand | undefined
      while (receiver.isCurrent()) {
        const claimed = transaction(tx => {
          if (!authorizeLocalSession(tx.identity.account(), session)) return
          let cursor = after
          for (;;) {
            const row = tx.tasks.nextQueued(cursor, clock())
            if (!row) return
            const now = clock()
            const lease = acquireSlots(tx, {
              id: newId(), executionId: row.execution.id, workerId: receiver.generation,
              workspaceId: row.task.workspaceId, engine: engineOf(row), now, expiresAt: now + leaseTtlMs,
              ...(limits ? { limits } : {}),
            })
            if (!lease) {
              // FIFO scan skips saturated scopes; later candidates in other workspaces may still fit.
              cursor = row
              continue
            }
            tx.tasks.change(row, { state: 'Preparing', now, eventId: newId() })
            return row
          }
        })
        if (!claimed) return last
        after = claimed
        const spec = specOf(claimed)
        const checked = spec?.success && spec.data.binding.agent_version_id === claimed.task.agentVersionId
          ? await catalog.preparePinnedBinding(session, spec.data.binding)
            .then(verify => ({ ok: true as const, verify }), (error: unknown) => ({ ok: false as const, error }))
          : { ok: false as const, error: new PlatformError('INVALID_MODEL_BINDING') }
        const command = transaction(tx => {
          const row = tx.tasks.findOwned(claimed.task.ownerId, claimed.task.id)
          if (row?.execution.state !== 'Preparing' || row.start.phase !== 'claimed' ||
              row.execution.revision !== claimed.execution.revision + 1 || row.start.id !== claimed.start.id) return
          const now = clock()
          const eventId = newId()
          if (!receiver.isCurrent()) {
            tx.tasks.change(row, { state: 'Queued', now, eventId })
            return
          }
          let start: StartCommand
          let timeoutMs: number
          try {
            if (!authorizeTaskContext(tx, row, session)) throw new PlatformError('ACCESS_DENIED')
            if (!checked.ok) throw checked.error
            const { resolved, profile } = checked.verify(tx)
            timeoutMs = profile.execution_timeout_ms
            const context = loadTurnContextView(tx, row.execution.id, hash)
            // The start plan carries only the fixed policy snapshot captured at acceptance/continuation;
            // missing tool_policy on old snapshots fails closed to "no tools" in the Worker.
            let toolPolicy: ToolPolicySnapshot | undefined
            const policyJson = tx.tasks.policyContent(row.execution.id)
            if (policyJson) {
              try {
                const snapshot = JSON.parse(policyJson) as { tool_policy?: unknown }
                const parsedPolicy = toolPolicySnapshotSchema.safeParse(snapshot?.tool_policy)
                if (parsedPolicy.success) toolPolicy = parsedPolicy.data
              } catch {
                // Malformed snapshots carry no allowlisted tools.
              }
            }
            const parsed = workerCommandSchema.parse({
              version: 1, generation: receiver.generation, kind: 'worker.command',
              command: 'start', command_id: row.start.id, execution_id: row.execution.id, revision: row.execution.revision + 1,
              plan: {
                runtime: resolved.runtime, runtime_profile_id: resolved.runtime_profile_id,
                route: resolved.route, model_binding_id: resolved.model_binding_id, goal: row.task.goal,
                ...(row.task.instructions === null ? {} : { instructions: row.task.instructions }),
                ...(context ? { context } : {}),
                ...(toolPolicy ? { tool_policy: toolPolicy } : {}),
                execution_timeout_ms: timeoutMs,
                approval_deadline_ms: approvalDeadlineMs,
              },
            })
            if (parsed.command !== 'start') throw new Error('Expected a start command')
            start = parsed
          } catch (error) {
            const wait = cooldown(error)
            if (wait) {
              const contentJson = JSON.stringify({ queue_wait: wait })
              tx.tasks.change(row, { state: 'Queued', now, eventId,
                snapshot: { id: newId(), digest: hash(contentJson), contentJson } })
            } else {
              const errorCode = error instanceof PlatformError ? error.code : 'INTERNAL_ERROR'
              tx.tasks.change(row, { state: 'Failed', errorCode, now, eventId })
            }
            return
          }
          tx.tasks.change(row, { state: 'Starting', generation: receiver.generation, timeoutMs, now, eventId })
          return start
        })
        if (command) {
          // Sending is already durable. A receiver error leaves the execution for T08 to reconcile.
          receiver.send(command)
          last = command
        }
      }
      return last
    },
  }
}

export type Scheduler = ReturnType<typeof createScheduler>
