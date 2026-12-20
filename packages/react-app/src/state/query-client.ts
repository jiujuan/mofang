// Query client factory: commands never auto-retry; idempotent reconciliation runs explicitly from the command flow.
import { QueryClient } from '@tanstack/react-query'

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
}
