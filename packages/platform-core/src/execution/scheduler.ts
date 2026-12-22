import {
  defaultApprovalDeadlineMs, defaultMaxOutputTokens, piTaskSpecSchema, workerCommandSchema, type WorkerCommand,
} from '@mofang/contracts/internal'
import type { QueueWait } from '@mofang/contracts/public'
import { authorizeTaskContext } from '../context/context-authorization.js'
import { loadTurnContextView } from '../context/context-repo.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'
import type { TaskRecord } from '../tasks/task-repo.js'
import { activeQueueWait } from '../tasks/task-view.js'
import type { BindingProbe, PinnedBindingProbe, StartBinding } from './binding-port.js'
import { taskDirectoryAdmission } from './directory-admission.js'
import { acquireSlots, defaultLeaseTtlMs, type SlotLimits } from './lease.js'
import { LOCAL_DEVICE_ID } from '../workspaces/workspaces-repo.js'
import { transitionExecution } from './transition.js'
import {
  workspaceErrorCode, type ExecutionWorkspaceProvider, type WorkspaceAccessMode, type WorkspaceBindingCheck,
  type WorkspaceInputFile, type WorkspaceLimits, type WorkspacePlan,
} from './workspace-provider.js'

type StartCommand = Extract<WorkerCommand, { command: 'start' }>
type TaskWorkspaceStatus = 'pending' | 'provisioning' | 'ready' | 'failed' | 'cleaned'

export interface StartReceiver {
  generation: string
  isCurrent(): boolean
  send(command: StartCommand): void
}

export interface SchedulerDeps extends ServiceDependencies {
  catalog: PinnedBindingProbe<StartBinding>
  limits?: SlotLimits
  leaseTtlMs?: number
  approvalDeadlineMs?: number
  /** Directory binding recheck used before seeding a task copy. */
  workspaceBinding?: WorkspaceBindingCheck
  /** Host-side task copy and per-turn workspace provider; absent for legacy plans. */
  workspaceProvider?: ExecutionWorkspaceProvider
  /** Enables controlled workspace writes only for verified engine/OS combinations. */
  workspaceWriteEnabled?: boolean
  workspaceLimits?: Partial<WorkspaceLimits>
  /** Device scope used to resolve physical directory admission for bound workspaces. */
  deviceId?: () => string
}

interface PinnedWorkspace {
  taskId: string
  executionId: string
  turnId: string
  turnNo: number
  directoryVersionId: string
  pinnedStatus: TaskWorkspaceStatus
  sourcePath: string
  inputs: WorkspaceInputFile[]
}

type Preflight =
  | { kind: 'stop' }
  | {
    kind: 'ready'
    timeoutMs: number
    accessMode: WorkspaceAccessMode
    workspace?: PinnedWorkspace
  }

const settledTurnWorkspaceStatuses = new Set(['sealed', 'restored', 'cleaned'])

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

// A task requires controlled workspace writes when its released policy allows write-capable tools.
function requiresWorkspaceWrite(binding: StartBinding): boolean {
  return (binding.toolPolicy?.tools ?? []).some(tool =>
    tool.rules?.kind === 'workspace_write' || tool.rules?.kind === 'shell_command')
}

export function createScheduler({
  transaction, clock, newId, hash, catalog, limits, leaseTtlMs = defaultLeaseTtlMs,
  approvalDeadlineMs = defaultApprovalDeadlineMs, workspaceBinding, workspaceProvider,
  workspaceWriteEnabled = false, workspaceLimits, deviceId,
}: SchedulerDeps) {
  const currentDevice = deviceId ?? (() => LOCAL_DEVICE_ID)
  // A previous turn must seal or restore its task copy before the same task can start another turn.
  function hasUnsettledTurnWorkspace(tx: LocalTransaction, taskId: string): boolean {
    const latest = tx.turnWorkspaces.listByTask(taskId).at(-1)
    return latest !== undefined && !settledTurnWorkspaceStatuses.has(latest.status)
  }

  function claimedRow(tx: LocalTransaction, claimed: TaskRecord): TaskRecord | undefined {
    const row = tx.tasks.findOwned(claimed.task.ownerId, claimed.task.id)
    return row?.execution.state === 'Preparing' && row.start.phase === 'claimed' &&
      row.execution.revision === claimed.execution.revision + 1 && row.start.id === claimed.start.id
      ? row : undefined
  }

  function failClaimed(claimed: TaskRecord, errorCode: string) {
    transaction(tx => {
      const row = claimedRow(tx, claimed)
      if (!row) return
      transitionExecution(tx, row, { state: 'Failed', errorCode, now: clock(), eventId: newId() })
    })
  }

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
            const now = clock()
            let row = tx.tasks.nextQueued(cursor)
            while (row && activeQueueWait(row, now)) {
              cursor = row
              row = tx.tasks.nextQueued(cursor)
            }
            if (!row) return
            // Defer while the task's previous turn still needs to seal or restore the copy.
            if (hasUnsettledTurnWorkspace(tx, row.task.id)) {
              cursor = row
              continue
            }
            const directory = taskDirectoryAdmission(tx, row.task, currentDevice())
            const lease = acquireSlots(tx, {
              id: newId(), executionId: row.execution.id, workerId: receiver.generation,
              workspaceId: row.task.workspaceId, engine: engineOf(row), now, expiresAt: now + leaseTtlMs,
              ...(limits ? { limits } : {}),
              ...(directory ? { directory } : {}),
            })
            if (!lease) {
              // FIFO scan skips saturated scopes; later candidates in other workspaces may still fit.
              cursor = row
              continue
            }
            transitionExecution(tx, row, { state: 'Preparing', now, eventId: newId() })
            return row
          }
        })
        if (!claimed) return last
        after = claimed
        const spec = specOf(claimed)
        const checked: BindingProbe<StartBinding> = spec?.success && spec.data.binding.agent_version_id === claimed.task.agentVersionId
          ? await catalog.preparePinnedBinding(session, spec.data.binding)
          : { ok: false, error: new PlatformError('INVALID_MODEL_BINDING') }

        // First transaction validates the claim, binding and directory authorization and reads the
        // workspace inputs. All file I/O happens after this transaction commits.
        const preflight = transaction((tx): Preflight => {
          const row = claimedRow(tx, claimed)
          if (!row) return { kind: 'stop' }
          const now = clock()
          const eventId = newId()
          if (!receiver.isCurrent()) {
            transitionExecution(tx, row, { state: 'Queued', now, eventId })
            return { kind: 'stop' }
          }
          const deferForCooldown = (target: TaskRecord, wait: QueueWait | undefined) => {
            if (!wait) return false
            const contentJson = JSON.stringify({ queue_wait: wait })
            transitionExecution(tx, target, { state: 'Queued', now, eventId,
              snapshot: { id: newId(), digest: hash(contentJson), contentJson } })
            return true
          }
          let timeoutMs: number
          let accessMode: WorkspaceAccessMode
          let workspace: PinnedWorkspace | undefined
          try {
            if (!authorizeTaskContext(tx, row, session)) throw new PlatformError('ACCESS_DENIED')
            if (!checked.ok) {
              if (deferForCooldown(row, checked.wait)) return { kind: 'stop' }
              throw checked.error
            }
            const verified = checked.verify(tx)
            if (!verified.ok) {
              if (deferForCooldown(row, verified.wait)) return { kind: 'stop' }
              throw verified.error
            }
            timeoutMs = verified.value.profile.execution_timeout_ms
            accessMode = requiresWorkspaceWrite(verified.value) ? 'workspace_write' : 'read_only'
            const pinned = tx.taskWorkspaces.find(row.task.id)
            if (pinned) {
              if (!workspaceBinding) throw new PlatformError('WORKSPACE_PROVISION_FAILED')
              const binding = workspaceBinding(tx, {
                ownerId: row.task.ownerId, taskId: row.task.id, workspaceId: row.task.workspaceId, now,
              })
              const turnInputs = tx.turns.turnInputs(row.turn.id)
              const objects = turnInputs.length
                ? tx.context.inputObjects(turnInputs.map(input => input.inputId)) : []
              const objectsById = new Map(objects.map(object => [object.id, object]))
              const inputs: WorkspaceInputFile[] = []
              for (const input of turnInputs) {
                const object = objectsById.get(input.inputId)
                if (!object) throw new PlatformError('INPUT_REF_UNAVAILABLE')
                inputs.push({
                  name: input.nameKey, sha256: input.sha256, sizeBytes: object.sizeBytes, objectRef: object.objectRef,
                })
              }
              workspace = {
                taskId: row.task.id, executionId: row.execution.id, turnId: row.turn.id,
                turnNo: row.turn.turnNo,
                directoryVersionId: pinned.directoryVersionId, pinnedStatus: pinned.status,
                sourcePath: binding.sourcePath, inputs,
              }
            }
          } catch (error) {
            const errorCode = error instanceof PlatformError ? error.code : 'INTERNAL_ERROR'
            transitionExecution(tx, row, { state: 'Failed', errorCode, now, eventId })
            return { kind: 'stop' }
          }
          return { kind: 'ready', timeoutMs, accessMode, ...(workspace ? { workspace } : {}) }
        })
        if (preflight.kind === 'stop') continue

        const pin = preflight.workspace
        let workspacePlan: WorkspacePlan | undefined
        let baselineRef: string | undefined
        if (pin) {
          if (!workspaceProvider) {
            failClaimed(claimed, 'WORKSPACE_PROVISION_FAILED')
            continue
          }
          if (preflight.accessMode === 'workspace_write' && !workspaceWriteEnabled) {
            failClaimed(claimed, 'WORKSPACE_EDIT_UNSUPPORTED')
            continue
          }
          if (pin.pinnedStatus !== 'ready') {
            const marked = transaction(tx => {
              const row = claimedRow(tx, claimed)
              if (!row) return false
              tx.taskWorkspaces.update(pin.taskId, { status: 'provisioning', errorCode: null, updatedAt: clock() })
              return true
            })
            if (!marked) continue
            try {
              const input = {
                taskId: pin.taskId, directoryVersionId: pin.directoryVersionId, sourcePath: pin.sourcePath,
              }
              const location = pin.pinnedStatus === 'cleaned'
                ? await workspaceProvider.rebuild(input)
                : await workspaceProvider.provision(input)
              const saved = transaction(tx => {
                const row = claimedRow(tx, claimed)
                if (!row) return false
                tx.taskWorkspaces.update(pin.taskId, {
                  status: 'ready', mode: location.mode, workRoot: location.workRoot, errorCode: null, updatedAt: clock(),
                })
                return true
              })
              if (!saved) continue
            } catch (error) {
              const errorCode = workspaceErrorCode(error)
              transaction(tx => {
                const row = claimedRow(tx, claimed)
                if (!row) return
                tx.taskWorkspaces.update(pin.taskId, { status: 'failed', errorCode, updatedAt: clock() })
                transitionExecution(tx, row, { state: 'Failed', errorCode, now: clock(), eventId: newId() })
              })
              continue
            }
          }
          try {
            const preparation = await workspaceProvider.prepareTurn({
              taskId: pin.taskId, executionId: pin.executionId, turnId: pin.turnId,
              turnNo: pin.turnNo, accessMode: preflight.accessMode, inputs: pin.inputs,
              ...(workspaceLimits ? { limits: workspaceLimits } : {}),
            })
            workspacePlan = preparation.plan
            baselineRef = preparation.baselineRef
          } catch (error) {
            const errorCode = workspaceErrorCode(error)
            transaction(tx => {
              const row = claimedRow(tx, claimed)
              if (!row) return
              transitionExecution(tx, row, { state: 'Failed', errorCode, now: clock(), eventId: newId() })
            })
            continue
          }
        }

        const result = transaction(tx => {
          const row = claimedRow(tx, claimed)
          if (!row) return { kind: 'stale' as const }
          const now = clock()
          const eventId = newId()
          if (!receiver.isCurrent()) {
            transitionExecution(tx, row, { state: 'Queued', now, eventId })
            return { kind: 'queued' as const }
          }
          try {
            if (!authorizeTaskContext(tx, row, session)) throw new PlatformError('ACCESS_DENIED')
            if (!checked.ok) throw checked.error
            const verified = checked.verify(tx)
            if (!verified.ok) throw verified.error
            const timeoutMs = verified.value.profile.execution_timeout_ms
            const view = loadTurnContextView(tx, row.execution.id, hash)
            const parsed = workerCommandSchema.parse({
              version: 1, generation: receiver.generation, kind: 'worker.command',
              command: 'start', command_id: row.start.id, execution_id: row.execution.id, revision: row.execution.revision + 1,
              plan: {
                runtime: verified.value.resolved.runtime, route: verified.value.resolved.route, goal: row.task.goal,
                ...(row.task.instructions === null ? {} : { instructions: row.task.instructions }),
                ...(view ? { context: { messages: view.messages, current_message_id: view.current_message_id } } : {}),
                execution_timeout_ms: timeoutMs,
                max_output_tokens: defaultMaxOutputTokens,
                approval_deadline_ms: approvalDeadlineMs,
                ...(workspacePlan ? { workspace: workspacePlan } : {}),
              },
            })
            if (parsed.command !== 'start') throw new Error('Expected a start command')
            if (workspacePlan && baselineRef && pin) {
              tx.turnWorkspaces.add({
                executionId: pin.executionId, taskId: pin.taskId, turnId: pin.turnId, baselineRef,
                workRoot: workspacePlan.work_root, executionRoot: workspacePlan.execution_root,
                inputsRoot: workspacePlan.inputs_root, outputRoot: workspacePlan.output_root,
                accessMode: workspacePlan.access_mode, status: 'prepared', sealedRef: null, sealedDigest: null,
                errorCode: null, createdAt: now, updatedAt: now, settledAt: null,
              })
            }
            transitionExecution(tx, row, { state: 'Starting', generation: receiver.generation, timeoutMs, now, eventId })
            return { kind: 'start' as const, command: parsed }
          } catch (error) {
            const errorCode = error instanceof PlatformError ? error.code : 'INTERNAL_ERROR'
            transitionExecution(tx, row, { state: 'Failed', errorCode, now, eventId })
            return { kind: 'failed' as const }
          }
        })
        if (result.kind === 'start') {
          // Sending is already durable. A receiver error leaves the execution for T08 to reconcile.
          receiver.send(result.command)
          last = result.command
        } else if (workspacePlan && baselineRef && pin && workspaceProvider) {
          // The turn never started, so keep the task copy at its pre-turn baseline.
          try {
            await workspaceProvider.restoreTurn({
              taskId: pin.taskId, executionId: pin.executionId, baselineRef,
            })
          } catch {
            // Best effort: the next dispatch prepares a fresh baseline from the unchanged copy.
          }
        }
      }
      return last
    },
  }
}

export type Scheduler = ReturnType<typeof createScheduler>
