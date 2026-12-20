// Per-task context provenance query shared by the right-panel source cards.
import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'

export function useTaskContext(taskId: string | undefined) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.tasks.context(taskId),
    enabled: !!taskId,
    retry: false,
    queryFn: () => {
      if (!taskId) throw new Error('Missing task')
      return client.taskContext({ task_id: taskId })
    },
  })
}

export type TaskContextState = ReturnType<typeof useTaskContext>
