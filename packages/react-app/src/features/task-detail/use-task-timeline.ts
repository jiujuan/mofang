// Turn timeline query shared by the conversation, progress and delivery views.
import { useQuery } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import type { TaskView } from '@mofang/contracts/public'
import { timelineKey } from './use-tasks.js'

export function useTaskTimeline(client: PlatformClient, task: TaskView | undefined, enabled = true) {
  return useQuery({
    queryKey: timelineKey(task?.task_id),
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
