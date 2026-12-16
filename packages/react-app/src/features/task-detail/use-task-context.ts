// Per-task context provenance query shared by the right-panel source cards.
import { useQuery } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import { contextKey } from './use-tasks.js'

export function useTaskContext(client: PlatformClient, taskId: string | undefined) {
  return useQuery({
    queryKey: contextKey(taskId),
    enabled: !!taskId,
    retry: false,
    queryFn: () => {
      if (!taskId) throw new Error('Missing task')
      return client.taskContext({ task_id: taskId })
    },
  })
}

export type TaskContextState = ReturnType<typeof useTaskContext>
