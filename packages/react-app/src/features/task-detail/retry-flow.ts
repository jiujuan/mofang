// Retry submission flow: confirmation gating on top of the shared command flow for idempotent tasks.retry calls.
import type { PlatformClient } from '@mofang/client'
import type { RetryTaskInput, RetryTaskReceipt, TaskView, TurnTimeline } from '@mofang/contracts/public'
import { createCommandFlow, type CommandIntent, type CommandState } from '../../state/command-flow.js'

export interface RetryTarget {
  taskId: string
  workspaceId: string
  turnId: string
  executionId: string
  attemptNo: number
  expectedRevision: number
}

export interface RetryIntent extends CommandIntent {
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
    operation: 'tasks.retry', key, requestId, target,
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

// The flow owns per-task confirmation and in-flight locks; command execution, idempotency keys and reconciliation
// are delegated to the shared command flow.
export function createRetryFlow(
  client: Pick<PlatformClient, 'retryTask' | 'lookupRequest'>,
  hooks: RetryFlowHooks,
  options: RetryFlowOptions = {},
) {
  const newKey = options.newKey ?? (() => crypto.randomUUID())
  const newRequestId = options.newRequestId ?? (() => crypto.randomUUID())
  const confirming = new Map<string, RetryTarget>()

  function phaseFromState(state: CommandState<RetryIntent, RetryTaskReceipt>): RetryPhase {
    switch (state.state) {
      case 'sending':
        return { state: 'sending', intent: state.intent }
      case 'accepted':
        return {
          state: 'accepted',
          message: state.result ? acceptedNotice(state.result) : '重试已受理，等待新尝试开始。',
          turnId: state.intent.target.turnId,
        }
      case 'uncertain':
        return { state: 'uncertain', intent: state.intent, message: state.message }
      case 'error':
        return { state: 'error', message: state.message, turnId: state.intent.target.turnId }
    }
  }

  const flow = createCommandFlow<RetryIntent, RetryTaskReceipt>({
    newRequestId,
    lookup: async intent => {
      const receipt = await client.lookupRequest({ operation: 'tasks.retry', idempotency_key: intent.key })
      return { found: lookupAccepted(receipt, intent) }
    },
    send: (intent, metadata) => client.retryTask(intent.input, metadata),
    describeFailure: failure => ({
      rejected: '重试未受理。' + failure.message,
      uncertain: failure.message,
    }),
    onChange(taskId, state) {
      hooks.onChange(taskId, state ? phaseFromState(state) : idleRetry)
    },
    onAccepted(taskId, intent) {
      hooks.onAccepted(taskId, intent.target.workspaceId)
    },
  })

  function phaseOf(taskId: string): RetryPhase {
    const target = confirming.get(taskId)
    if (target) return { state: 'confirming', target }
    const state = flow.stateOf(taskId)
    return state ? phaseFromState(state) : idleRetry
  }

  return {
    phaseOf,
    open(task: Pick<TaskView, 'task_id' | 'workspace_id' | 'turn_id' | 'execution_id' | 'attempt_no' | 'revision'>, turn: Pick<TurnTimeline, 'turn_id' | 'attempt_no'>) {
      const current = phaseOf(task.task_id)
      // An accepted retry or a pending reconciliation must be resolved before any new confirmation can start.
      if (current.state === 'confirming' || current.state === 'sending' || current.state === 'uncertain' || current.state === 'accepted') return false
      const target = retryTarget(task, turn)
      if (!target) return false
      confirming.set(task.task_id, target)
      hooks.onChange(task.task_id, { state: 'confirming', target })
      return true
    },
    cancel(taskId: string) {
      if (!confirming.has(taskId)) return
      confirming.delete(taskId)
      hooks.onChange(taskId, idleRetry)
    },
    confirm(taskId: string) {
      const target = confirming.get(taskId)
      if (!target) return
      confirming.delete(taskId)
      return flow.execute(taskId, createRetryIntent(target, newKey(), newRequestId()))
    },
    reconcile(taskId: string) {
      const current = flow.stateOf(taskId)
      if (!current || current.state !== 'uncertain') return
      return flow.reconcile(taskId)
    },
    dismiss(taskId: string) {
      const current = flow.stateOf(taskId)
      if (current?.state === 'accepted' || current?.state === 'error') flow.clear(taskId)
    },
    // A sending or uncertain retry persisted before a remount resumes as pending reconciliation under its original key.
    restore(taskId: string, phase: RetryPhase) {
      if (phase.state === 'uncertain') flow.restore(taskId, phase.intent, phase.message)
      else if (phase.state === 'sending') flow.restore(taskId, phase.intent, '上次重试回执未确认，请核对原请求。')
    },
  }
}

export type RetryFlow = ReturnType<typeof createRetryFlow>
