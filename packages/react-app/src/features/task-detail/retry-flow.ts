// Retry submission flow: confirmation gating, idempotent tasks.retry calls and lost-reply reconciliation.
import type { PlatformClient } from '@mofang/client'
import { apiErrorSchema } from '@mofang/contracts/public'
import type { RetryTaskInput, RetryTaskReceipt, TaskView, TurnTimeline } from '@mofang/contracts/public'

export interface RetryTarget {
  taskId: string
  workspaceId: string
  turnId: string
  executionId: string
  attemptNo: number
  expectedRevision: number
}

export interface RetryIntent {
  key: string
  requestId: string
  input: RetryTaskInput
  target: RetryTarget
}

export type RetryPhase =
  | { state: 'idle' }
  | { state: 'confirming'; target: RetryTarget }
  | { state: 'sending'; intent: RetryIntent }
  | { state: 'accepted'; message: string; turnId: string }
  | { state: 'uncertain'; intent: RetryIntent; message: string }
  | { state: 'error'; message: string; turnId: string }

export const idleRetry: RetryPhase = { state: 'idle' }

export function retryTarget(
  task: Pick<TaskView, 'task_id' | 'workspace_id' | 'turn_id' | 'execution_id' | 'attempt_no' | 'revision'>,
  turn: Pick<TurnTimeline, 'turn_id' | 'attempt_no'>,
): RetryTarget | undefined {
  if (!task.turn_id) return undefined
  return {
    taskId: task.task_id, workspaceId: task.workspace_id, turnId: task.turn_id,
    executionId: task.execution_id, attemptNo: task.attempt_no ?? turn.attempt_no ?? 1,
    expectedRevision: task.revision,
  }
}

export function createRetryIntent(target: RetryTarget, key: string, requestId: string): RetryIntent {
  return {
    key, requestId, target,
    input: {
      task_id: target.taskId, turn_id: target.turnId,
      execution_id: target.executionId, expected_revision: target.expectedRevision,
    },
  }
}

export function acceptedNotice(receipt: Pick<RetryTaskReceipt, 'attempt_no'>) {
  return `重试已受理，第 ${receipt.attempt_no} 次尝试等待执行。`
}

function lookupAccepted(receipt: Awaited<ReturnType<PlatformClient['lookupRequest']>>, intent: RetryIntent) {
  return receipt.status === 'found' && receipt.resource.operation === 'tasks.retry' &&
    receipt.resource.task_id === intent.input.task_id && receipt.resource.turn_id === intent.input.turn_id
}

export interface RetryFlowHooks {
  onChange(taskId: string, phase: RetryPhase): void
  onAccepted(taskId: string, workspaceId: string): void
}

export interface RetryFlowOptions {
  newKey?: () => string
  newRequestId?: () => string
}

// The flow owns per-task phases and in-flight locks so confirmation, resend and lookup stay one intent.
export function createRetryFlow(
  client: Pick<PlatformClient, 'retryTask' | 'lookupRequest'>,
  hooks: RetryFlowHooks,
  options: RetryFlowOptions = {},
) {
  const newKey = options.newKey ?? (() => crypto.randomUUID())
  const newRequestId = options.newRequestId ?? (() => crypto.randomUUID())
  const phases = new Map<string, RetryPhase>()
  const inFlight = new Set<string>()

  function phaseOf(taskId: string) {
    return phases.get(taskId) ?? idleRetry
  }

  function set(taskId: string, phase: RetryPhase) {
    phases.set(taskId, phase)
    hooks.onChange(taskId, phase)
  }

  async function send(taskId: string, intent: RetryIntent, verifyFirst: boolean) {
    if (inFlight.has(taskId)) return
    inFlight.add(taskId)
    set(taskId, { state: 'sending', intent })
    let checking = verifyFirst
    let active = intent
    try {
      let accepted = false
      if (checking) {
        const receipt = await client.lookupRequest({ operation: 'tasks.retry', idempotency_key: active.key })
        accepted = lookupAccepted(receipt, active)
        checking = false
      }
      if (!accepted) {
        // A verified miss keeps the original idempotency key and only advances the request id.
        if (verifyFirst) active = { ...active, requestId: newRequestId() }
        const receipt = await client.retryTask(active.input, {
          request_id: active.requestId, idempotency_key: active.key,
        })
        set(taskId, { state: 'accepted', message: acceptedNotice(receipt), turnId: active.target.turnId })
        hooks.onAccepted(taskId, active.target.workspaceId)
        return
      }
      set(taskId, { state: 'accepted', message: '重试已受理，等待新尝试开始。', turnId: active.target.turnId })
      hooks.onAccepted(taskId, active.target.workspaceId)
    } catch (error) {
      const parsed = apiErrorSchema.safeParse(error)
      const message = parsed.success
        ? parsed.data.message + ' 诊断编号 ' + parsed.data.diagnostic_id
        : '本机平台连接中断。'
      if (checking || !parsed.success || parsed.data.next_action === 'lookup_request') {
        set(taskId, { state: 'uncertain', intent: active, message })
      } else {
        set(taskId, { state: 'error', message: '重试未受理。' + message, turnId: active.target.turnId })
      }
    } finally {
      inFlight.delete(taskId)
    }
  }

  return {
    phaseOf,
    open(task: Pick<TaskView, 'task_id' | 'workspace_id' | 'turn_id' | 'execution_id' | 'attempt_no' | 'revision'>, turn: Pick<TurnTimeline, 'turn_id' | 'attempt_no'>) {
      const current = phaseOf(task.task_id)
      // An accepted retry or a pending reconciliation must be resolved before any new confirmation can start.
      if (current.state === 'confirming' || current.state === 'sending' || current.state === 'uncertain' || current.state === 'accepted') return false
      const target = retryTarget(task, turn)
      if (!target) return false
      set(task.task_id, { state: 'confirming', target })
      return true
    },
    cancel(taskId: string) {
      if (phaseOf(taskId).state !== 'confirming') return
      set(taskId, idleRetry)
    },
    confirm(taskId: string) {
      const current = phaseOf(taskId)
      if (current.state !== 'confirming') return
      const intent = createRetryIntent(current.target, newKey(), newRequestId())
      return send(taskId, intent, false)
    },
    reconcile(taskId: string) {
      const current = phaseOf(taskId)
      if (current.state !== 'uncertain') return
      return send(taskId, current.intent, true)
    },
    dismiss(taskId: string) {
      const current = phaseOf(taskId)
      if (current.state === 'accepted' || current.state === 'error') set(taskId, idleRetry)
    },
  }
}

export type RetryFlow = ReturnType<typeof createRetryFlow>
