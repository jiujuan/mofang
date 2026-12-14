import { piTaskSpecSchema, taskContextSpecSchema, workerCommandSchema, type WorkerCommand } from '@mofang/contracts/internal'
import type { QueueWait } from '@mofang/contracts/public'
import { ModelAccessError, type PiCatalog } from '../application/pi-catalog.js'
import { PlatformError } from '../application/platform-error.js'
import type { WorkspaceDependencies } from '../application/workspaces.js'
import type { LocalTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import type { TaskRecord } from '../tasks/task-repo.js'

type StartCommand = Extract<WorkerCommand, { command: 'start' }>
interface StartReceiver {
  generation: string
  isCurrent(): boolean
  send(command: StartCommand): void
}

function activeAuthorization(tx: LocalTransaction, row: TaskRecord, session: LocalSession) {
  const auth = authorizeLocalSession(tx.identity.account(), session)
  const ctx = taskContextSpecSchema.parse(JSON.parse(row.contextJson))
  return auth && auth.actorId === row.task.ownerId && ctx.actor_id === auth.actorId &&
    ctx.instance_id === auth.instanceId && session.authVersion === ctx.auth_version && session.securityEpoch === ctx.security_epoch &&
    ctx.workspace_id === row.task.workspaceId && tx.workspaces.findOwned(auth.actorId, ctx.workspace_id)
}

function cooldown(error: unknown): QueueWait | undefined {
  if (!(error instanceof ModelAccessError) || error.access.state === 'available') return
  const { reason, scope, cooldown_until } = error.access
  if ((reason === 'rate_limited' || reason === 'quota_exhausted') && cooldown_until) return { reason, scope, cooldown_until }
}

export function createTaskQueue(deps: WorkspaceDependencies & { catalog: Pick<PiCatalog, 'preparePinnedBinding'> }) {
  const { transaction, clock, newId, hash, catalog } = deps
  return {
    async dispatchNext(session: LocalSession, receiver: StartReceiver): Promise<StartCommand | undefined> {
      let after: TaskRecord | undefined
      while (receiver.isCurrent()) {
        const claimed = transaction(tx => {
          if (!authorizeLocalSession(tx.identity.account(), session)) return
          const row = tx.tasks.nextQueued(after, clock())
          if (!row) return
          tx.tasks.change(row, { state: 'Preparing', now: clock(), eventId: newId() })
          return row
        })
        if (!claimed) return
        after = claimed
        const spec = piTaskSpecSchema.safeParse(JSON.parse(claimed.specJson))
        const checked = spec.success && spec.data.binding.agent_version_id === claimed.task.agentVersionId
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
            if (!activeAuthorization(tx, row, session)) throw new PlatformError('ACCESS_DENIED')
            if (!checked.ok) throw checked.error
            const { resolved, profile } = checked.verify(tx)
            timeoutMs = profile.execution_timeout_ms
            const parsed = workerCommandSchema.parse({
              version: 1, generation: receiver.generation, kind: 'worker.command',
              command: 'start', command_id: row.start.id, execution_id: row.execution.id, revision: row.execution.revision + 1,
              plan: {
                runtime: resolved.runtime, runtime_profile_id: resolved.runtime_profile_id,
                route: resolved.route, model_binding_id: resolved.model_binding_id, goal: row.task.goal,
                ...(row.task.instructions === null ? {} : { instructions: row.task.instructions }),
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
          return command
        }
      }
    },
  }
}
