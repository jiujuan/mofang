// Task-detail approval query: reads the requester-scoped approval list and keeps it fresh while a decision waits.
import { useQuery } from '@tanstack/react-query'
import type { TaskView } from '@mofang/contracts/public'
import { queryKeys } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'

export function useTaskApprovals(task: TaskView | undefined, enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.approvals.list,
    enabled: enabled && !!task,
    retry: false,
    queryFn: () => client.listApprovals({}),
    refetchInterval: query => {
      const pending = query.state.data?.items.some(item => item.status === 'Pending')
      return pending || task?.task_result === 'pending' ? 1500 : false
    },
  })
}

export type TaskApprovalsState = ReturnType<typeof useTaskApprovals>
