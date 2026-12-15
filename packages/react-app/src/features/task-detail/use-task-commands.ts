// Task detail command hook: stop, inspect and reconcile intents with execution-bound retries.
import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import { apiErrorSchema } from '@mofang/contracts/public'
import type { TaskView } from '@mofang/contracts/public'
import { deliveryKey, taskKey, taskListKey } from './use-tasks.js'
import { newestSnapshot } from './task-progress.js'

// Task detail command hook: stop intents keep the execution they were created for so retries never target a new turn.
interface CancelIntent { key: string; revision: number; executionId: string }
interface TaskCommandState { busy?: boolean; message?: string; pending?: CancelIntent }

export function useTaskCommands(client: PlatformClient) {
  const cache = useQueryClient()
  const running = useRef(new Set<string>())
  const [states, setStates] = useState<Partial<Record<string, TaskCommandState>>>({})

  async function run(task: TaskView, action: 'stop' | 'inspect' | 'reconcile') {
    const id = task.task_id
    if (running.current.has(id)) return
    const intent = action === 'reconcile' ? states[id]?.pending
      : { key: crypto.randomUUID(), revision: task.revision, executionId: task.execution_id }
    if (!intent) return
    running.current.add(id)
    const update = (state: TaskCommandState) => setStates(current => ({ ...current, [id]: state }))
    update({ busy: true })
    let checking = action === 'reconcile'
    try {
      if (action === 'inspect') {
        const snapshot = await client.inspectTask({ task_id: id })
        cache.setQueryData<TaskView>(taskKey(id), previous => newestSnapshot(previous, snapshot))
      } else {
        let accepted = false
        if (checking) {
          const receipt = await client.lookupRequest({ operation: 'tasks.cancel', idempotency_key: intent.key })
          accepted = receipt.status === 'found' && receipt.resource.operation === 'tasks.cancel' && receipt.resource.task_id === id
          checking = false
        }
        if (!accepted) await client.cancelTask({
          task_id: id, execution_id: intent.executionId, expected_revision: intent.revision,
        }, {
          request_id: crypto.randomUUID(), idempotency_key: intent.key,
        })
      }
      update({})
    } catch (error) {
      const parsed = apiErrorSchema.safeParse(error)
      const message = parsed.success ? parsed.data.message + ' 诊断编号 ' + parsed.data.diagnostic_id : '本机平台连接中断。'
      const uncertain = action !== 'inspect' && (checking || !parsed.success || parsed.data.next_action === 'lookup_request')
      update(uncertain ? { pending: intent, message: '停止请求待核对。' + message } : { message })
    } finally {
      running.current.delete(id)
      void cache.invalidateQueries({ queryKey: taskKey(id) })
      void cache.invalidateQueries({ queryKey: taskListKey(task.workspace_id) })
      void cache.invalidateQueries({ queryKey: deliveryKey(id) })
    }
  }

  return { states, run: (task: TaskView, action: Parameters<typeof run>[1]) => void run(task, action) }
}

export type TaskCommands = ReturnType<typeof useTaskCommands>
