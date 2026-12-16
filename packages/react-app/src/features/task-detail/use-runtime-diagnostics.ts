// Per-diagnostic read-only summary query used by failure hints in the conversation.
import { useQuery } from '@tanstack/react-query'
import type { PlatformClient } from '@mofang/client'
import { diagnosticKey } from './use-tasks.js'

export function useRuntimeDiagnostics(client: PlatformClient, diagnosticId: string | undefined) {
  return useQuery({
    queryKey: diagnosticKey(diagnosticId),
    enabled: !!diagnosticId,
    retry: false,
    queryFn: () => {
      if (!diagnosticId) throw new Error('Missing diagnostic id')
      return client.runtimeDiagnostics({ diagnostic_id: diagnosticId })
    },
  })
}

export type RuntimeDiagnosticsState = ReturnType<typeof useRuntimeDiagnostics>
