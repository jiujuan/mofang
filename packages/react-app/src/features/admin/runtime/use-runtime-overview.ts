// Data hooks for the Admin runtime panel: cached overview query and idempotent read-only reprobe command flow.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { RuntimeReprobeResult } from '@mofang/contracts/public'
import { useCommandFlow } from '../../../hooks/use-command-flow.js'
import type { CommandIntent } from '../../../state/command-flow.js'
import { queryKeys } from '../../../state/query-keys.js'
import { usePlatformClient } from '../../../state/platform-context.js'
import { describeRuntimeCommandFailure } from './runtime-view-model.js'

export interface ReprobeIntent extends CommandIntent {
  readonly scope: 'runtime'
}

export function createReprobeIntent(): ReprobeIntent {
  return { operation: 'runtime.reprobe', scope: 'runtime', key: crypto.randomUUID(), requestId: crypto.randomUUID() }
}

const reprobeResource = 'runtime:reprobe'

export function useRuntimeOverview(enabled: boolean) {
  const client = usePlatformClient()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: queryKeys.runtime.overview,
    enabled,
    retry: false,
    queryFn: () => client.runtimeOverview({}),
  })
  const flow = useCommandFlow<ReprobeIntent, RuntimeReprobeResult>('admin-runtime:reprobe-command', {
    // runtime.reprobe is not registered in requests.lookup; replay under the same key is idempotent on the host.
    lookup: async () => ({ found: false }),
    send: (_intent, metadata) => client.runtimeReprobe({}, metadata),
    describeFailure: describeRuntimeCommandFailure,
    onAccepted: (_resource, _intent, result) => {
      if (!result) return
      queryClient.setQueryData(queryKeys.runtime.overview, result.overview)
      void queryClient.invalidateQueries({ queryKey: queryKeys.audit.listBase })
    },
  })
  const state = flow.stateOf(reprobeResource)
  return {
    query,
    reprobeState: state,
    runReprobe: () => flow.execute(reprobeResource, createReprobeIntent()),
    reconcileReprobe: () => flow.reconcile(reprobeResource),
    clearReprobe: () => flow.clear(reprobeResource),
  }
}
