// React adapter for the retry flow: keeps per-task phases and refreshes task, timeline and delivery queries after acceptance.
import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import type { TaskView, TurnTimeline } from '@mofang/contracts/public'
import { createRetryFlow, idleRetry, type RetryPhase } from './retry-flow.js'
import { contextKey, deliveryKey, recentTasksKey, taskKey, taskListKey, timelineKey } from './use-tasks.js'

export function useRetryTask(client: PlatformClient) {
  const cache = useQueryClient()
  const [phases, setPhases] = useState<Partial<Record<string, RetryPhase>>>({})
  const flow = useMemo(() => createRetryFlow(client, {
    onChange(taskId, phase) {
      setPhases(current => ({ ...current, [taskId]: phase }))
    },
    onAccepted(taskId, workspaceId) {
      // Acceptance only invalidates queries; the selected task stays put and events drive the new attempt state.
      void cache.invalidateQueries({ queryKey: taskKey(taskId) })
      void cache.invalidateQueries({ queryKey: taskListKey(workspaceId) })
      void cache.invalidateQueries({ queryKey: recentTasksKey })
      void cache.invalidateQueries({ queryKey: deliveryKey(taskId) })
      void cache.invalidateQueries({ queryKey: timelineKey(taskId) })
      void cache.invalidateQueries({ queryKey: contextKey(taskId) })
    },
  }), [cache, client])

  return {
    phases,
    open(task: Pick<TaskView, 'task_id' | 'workspace_id' | 'turn_id' | 'execution_id' | 'attempt_no' | 'revision'>,
      turn: Pick<TurnTimeline, 'turn_id' | 'attempt_no'>) {
      return flow.open(task, turn)
    },
    cancel(taskId: string) { flow.cancel(taskId) },
    confirm(taskId: string) { void flow.confirm(taskId) },
    reconcile(taskId: string) { void flow.reconcile(taskId) },
    dismiss(taskId: string) { flow.dismiss(taskId) },
    phase(taskId: string | undefined): RetryPhase {
      return (taskId ? phases[taskId] : undefined) ?? idleRetry
    },
  }
}

export type RetryTasks = ReturnType<typeof useRetryTask>
