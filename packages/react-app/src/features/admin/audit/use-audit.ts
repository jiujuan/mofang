// Admin audit query: read-only audit.list lookup driven by the active filter.
import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '../../../state/query-keys.js'
import { usePlatformClient } from '../../../state/platform-context.js'
import type { AuditFilter } from './audit-presentation.js'

export function useAuditList(filter: AuditFilter, enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.audit.list(filter),
    enabled,
    retry: false,
    queryFn: () => client.listAudit(filter),
  })
}

export type AuditListState = ReturnType<typeof useAuditList>
