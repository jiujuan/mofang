// Agent center queries: paginated owner-scoped list, detail, version history, runtime catalog and tool catalog.
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AgentStatus } from '@mofang/contracts/public'
import { queryKeys } from '../../../state/query-keys.js'
import { usePlatformClient } from '../../../state/platform-context.js'

export function useAgentList(enabled: boolean, status?: AgentStatus) {
  const client = usePlatformClient()
  return useInfiniteQuery({
    queryKey: queryKeys.agents.list(status ?? 'all'),
    enabled,
    retry: false,
    queryFn: ({ pageParam }) => client.listAgents({
      ...(status !== undefined ? { status } : {}),
      ...(pageParam !== undefined ? { cursor: pageParam } : {}),
      limit: 30,
    }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
  })
}

export function useAgentDetail(agentId: string | undefined, enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.agents.detail(agentId),
    enabled: enabled && agentId !== undefined,
    retry: false,
    queryFn: () => client.getAgent({ agent_id: agentId ?? '' }),
  })
}

export function useAgentVersionDetail(agentId: string | undefined, versionId: string | undefined, enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.agents.detail(agentId, versionId),
    enabled: enabled && agentId !== undefined && versionId !== undefined,
    retry: false,
    queryFn: async () => {
      const detail = await client.getAgent({ agent_id: agentId ?? '', agent_version_id: versionId ?? '' })
      return detail.requested_version ?? null
    },
  })
}

export function useAgentVersions(agentId: string | undefined, enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.agents.versions(agentId),
    enabled: enabled && agentId !== undefined,
    retry: false,
    queryFn: () => client.listAgentVersions({ agent_id: agentId ?? '', limit: 100 }),
  })
}

export function useAgentRuntimeOptions(enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.agents.runtimeOptions,
    enabled,
    retry: false,
    queryFn: () => client.runtimeOptions({}),
  })
}

export function useAgentTools(enabled = true) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.toolsList,
    enabled,
    retry: false,
    queryFn: () => client.listTools({}),
  })
}

export function useInvalidateAgentQueries() {
  const cache = useQueryClient()
  return async (options: { runtimeOptions?: boolean } = {}) => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: queryKeys.agents.listBase }),
      cache.invalidateQueries({ queryKey: queryKeys.agents.detailBase }),
      cache.invalidateQueries({ queryKey: queryKeys.agents.versionsBase }),
      ...(options.runtimeOptions ? [cache.invalidateQueries({ queryKey: queryKeys.agents.runtimeOptions })] : []),
    ])
  }
}
