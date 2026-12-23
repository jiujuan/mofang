// Data hook for the workbench overview snapshot; tab is part of the query key so switching tabs re-reads a consistent page.
import { useInfiniteQuery } from '@tanstack/react-query'
import type { WorkbenchOverviewTab } from '@mofang/contracts/public'
import { usePlatformClient } from '../../state/platform-context.js'
import { queryKeys } from '../../state/query-keys.js'

export function useWorkbenchOverview(tab: WorkbenchOverviewTab, enabled: boolean) {
  const client = usePlatformClient()
  return useInfiniteQuery({
    queryKey: queryKeys.workbench.overview(tab),
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => client.workbenchOverview({
      tab,
      limit: 20,
      ...(pageParam ? { cursor: pageParam } : {}),
    }),
    getNextPageParam: page => page.recent.next_cursor,
    retry: false,
    refetchInterval: query => {
      const first = query.state.data?.pages[0]
      if (!first) return false
      const activeWork = first.kpi.in_progress > 0 || first.recent.items.some(item => item.task_result === 'pending')
      return activeWork ? 3000 : false
    },
  })
}
