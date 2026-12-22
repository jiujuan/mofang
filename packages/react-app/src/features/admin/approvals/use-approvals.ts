// Admin approvals query: reads the reviewer-scoped approval list and keeps it fresh while any request is pending.
import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '../../../state/query-keys.js'
import { usePlatformClient } from '../../../state/platform-context.js'

export function useApprovals(enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.approvals.list,
    enabled,
    retry: false,
    queryFn: () => client.listApprovals({}),
    refetchInterval: query => (query.state.data?.items.some(item => item.status === 'Pending') ? 2000 : false),
  })
}

export type ApprovalsState = ReturnType<typeof useApprovals>
