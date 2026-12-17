// Shared command-failure presentation: one place for parsing platform errors, formatting their diagnostic id and
// classifying uncertain replies. Every error shown in the UI goes through here so wording cannot drift between hooks.
import { apiErrorSchema } from '@mofang/contracts/public'
import type { ApiError } from '@mofang/contracts/public'

export const connectionLostMessage = '本机平台连接中断。'

// The single parse boundary for structured errors. Anything else is treated as a transport failure.
export function parseApiError(error: unknown): ApiError | undefined {
  const parsed = apiErrorSchema.safeParse(error)
  return parsed.success ? parsed.data : undefined
}

// The single source for the diagnostic-id suffix, shared by full messages and id-only notices.
export function diagnosticSuffix(diagnosticId: string) {
  return ` 诊断编号 ${diagnosticId}`
}

export function withDiagnostic(message: string, diagnosticId: string) {
  return message + diagnosticSuffix(diagnosticId)
}

// Renders any error as display text: a structured error gets message plus diagnostic id, everything else gets the
// caller's fallback. Transport failures must not invent a platform-authored message.
export function formatApiError(error: unknown, fallback = connectionLostMessage): string {
  const apiError = parseApiError(error)
  return apiError ? withDiagnostic(apiError.message, apiError.diagnostic_id) : fallback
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
  const apiError = parseApiError(error)
  if (!apiError) return { error: undefined, message: fallback, uncertain: true }
  return {
    error: apiError,
    message: formatApiError(apiError, fallback),
    uncertain: !!options.checking || apiError.next_action === 'lookup_request',
  }
}
