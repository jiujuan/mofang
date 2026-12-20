// Per-diagnostic read-only summary query used by failure hints in the conversation.
import { useQuery } from '@tanstack/react-query'
import { queryKeys } from '../../state/query-keys.js'
import { usePlatformClient } from '../../state/platform-context.js'

export function useRuntimeDiagnostics(diagnosticId: string | undefined) {
  const client = usePlatformClient()
  return useQuery({
    queryKey: queryKeys.runtime.diagnostics(diagnosticId),
    enabled: !!diagnosticId,
    retry: false,
    queryFn: () => {
      if (!diagnosticId) throw new Error('Missing diagnostic id')
      return client.runtimeDiagnostics({ diagnostic_id: diagnosticId })
    },
  })
}

export type RuntimeDiagnosticsState = ReturnType<typeof useRuntimeDiagnostics>
