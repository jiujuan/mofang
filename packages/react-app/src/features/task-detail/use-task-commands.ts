// Task detail command hook: stop, inspect and reconcile intents scoped to the execution they were created for.
import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { TaskView } from '@mofang/contracts/public'
import { useCommandFlow } from '../../hooks/use-command-flow.js'
import { describeCommandError } from '../../lib/command-error.js'
import type { CommandIntent, CommandState } from '../../state/command-flow.js'
import { invalidateTaskViews } from '../../state/task-cache.js'
import { queryKeys } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'
import { newestSnapshot } from './task-progress.js'

// Command feedback keeps its execution id so a stop result from an old turn never surfaces on a newer turn.
interface CancelIntent extends CommandIntent {
  taskId: string
  revision: number
  executionId: string
}
interface TaskCommandState { busy?: boolean; message?: string; pending?: CancelIntent; executionId?: string }

function present(state: CommandState<CancelIntent, unknown> | undefined): TaskCommandState | undefined {
  if (!state || state.state === 'accepted') return undefined
  const executionId = state.intent.executionId
  if (state.state === 'sending') return { busy: true, executionId }
  if (state.state === 'uncertain') return { pending: state.intent, message: state.message, executionId }
  return { message: state.message, executionId }
}

export function useTaskCommands() {
  const client = usePlatformClient()
  const cache = useQueryClient()
  const inspecting = useRef(new Set<string>())
  const [inspectStates, setInspectStates] = useState<Partial<Record<string, TaskCommandState>>>({})
  const flow = useCommandFlow<CancelIntent, unknown>('task-detail:cancel-pending', {
    lookup: async intent => {
      const receipt = await client.lookupRequest({ operation: 'tasks.cancel', idempotency_key: intent.key })
      return {
        found: receipt.status === 'found' && receipt.resource.operation === 'tasks.cancel' &&
          receipt.resource.task_id === intent.taskId,
      }
    },
    send: (intent, metadata) => client.cancelTask({
      task_id: intent.taskId, execution_id: intent.executionId, expected_revision: intent.revision,
    }, metadata),
    describeFailure: failure => ({
      rejected: failure.message,
      uncertain: '停止请求待核对。' + failure.message,
    }),
  }, { restoreMessage: '停止请求待核对。请核对原请求。' })

  async function inspect(task: TaskView, executionId: string) {
    const id = task.task_id
    if (inspecting.current.has(id) || flow.stateOf(id)?.state === 'sending') return
    inspecting.current.add(id)
    const update = (state: TaskCommandState | undefined) =>
      setInspectStates(current => {
        const next = { ...current }
        if (state) next[id] = state
        else delete next[id]
        return next
      })
    update({ busy: true, executionId })
    try {
      const snapshot = await client.inspectTask({ task_id: id })
      cache.setQueryData<TaskView>(queryKeys.tasks.detail(id), previous => newestSnapshot(previous, snapshot))
      update(undefined)
    } catch (error) {
      update({ message: describeCommandError(error).message, executionId })
    } finally {
      inspecting.current.delete(id)
      void invalidateTaskViews(cache, { taskId: id, workspaceId: task.workspace_id })
    }
  }

  function run(task: TaskView, action: 'stop' | 'inspect' | 'reconcile') {
    const id = task.task_id
    const executionId = task.execution_id
    if (action === 'inspect') {
      void inspect(task, executionId)
      return
    }
    const current = flow.stateOf(id)
    if (current?.state === 'sending') return
    const intent = action === 'reconcile'
      ? (current?.state === 'uncertain' && current.intent.executionId === executionId ? current.intent : undefined)
      : {
          operation: 'tasks.cancel', key: crypto.randomUUID(), requestId: crypto.randomUUID(),
          taskId: id, revision: task.revision, executionId,
        }
    if (!intent) return
    const settled = action === 'reconcile' ? flow.reconcile(id) : flow.execute(id, intent)
    void settled.finally(() => invalidateTaskViews(cache, { taskId: id, workspaceId: task.workspace_id }))
  }

  const states: Partial<Record<string, TaskCommandState>> = {}
  for (const [taskId, state] of flow.entries()) {
    const presented = present(state)
    if (presented) states[taskId] = presented
  }
  for (const [taskId, state] of Object.entries(inspectStates)) {
    if (state) states[taskId] = { ...states[taskId], ...state }
  }

  return { states, run: (task: TaskView, action: Parameters<typeof run>[1]) => run(task, action) }
}

export type TaskCommands = ReturnType<typeof useTaskCommands>
