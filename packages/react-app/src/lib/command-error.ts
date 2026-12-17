// Shared command-failure presentation: one place for diagnostic-id formatting and uncertain-reply classification.
import { apiErrorSchema } from '@mofang/contracts/public'
import type { ApiError } from '@mofang/contracts/public'

export const connectionLostMessage = '本机平台连接中断。'

export function withDiagnostic(message: string, diagnosticId: string) {
  return `${message} 诊断编号 ${diagnosticId}`
}

export interface CommandFailure {
  error: ApiError | undefined
  message: string
  uncertain: boolean
}

// A lost reply (transport failure or lookup_request) leaves the command outcome unknown: resending under the same
// idempotency key is safe, so callers must offer reconciliation instead of reporting a definitive failure.
export function describeCommandError(error: unknown, options: {
  checking?: boolean
  fallback?: string
} = {}): CommandFailure {
  const fallback = options.fallback ?? connectionLostMessage
  const parsed = apiErrorSchema.safeParse(error)
  if (!parsed.success) {
    return { error: undefined, message: fallback, uncertain: true }
  }
  return {
    error: parsed.data,
    message: withDiagnostic(parsed.data.message, parsed.data.diagnostic_id),
    uncertain: !!options.checking || parsed.data.next_action === 'lookup_request',
  }
}
