// Turn timeline query shared by the conversation, progress and delivery views.
import { useQuery } from '@tanstack/react-query'
import type { TaskView } from '@mofang/contracts/public'
import { queryKeys } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'

export function useTaskTimeline(task: TaskView | undefined, enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.tasks.timeline(task?.task_id),
    enabled: enabled && !!task,
    retry: false,
    queryFn: () => {
      if (!task) throw new Error('Missing task')
      return client.taskTimeline({ task_id: task.task_id })
    },
    refetchInterval: task?.task_result === 'pending' ? 1500 : false,
  })
}

export type TaskTimelineState = ReturnType<typeof useTaskTimeline>
