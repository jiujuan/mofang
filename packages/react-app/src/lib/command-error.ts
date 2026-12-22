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

const directoryErrorMessages: Readonly<Record<string, string>> = {
  DIRECTORY_GRANT_INVALID: '目录授权已过期或无效，请重新选择目录。',
  DIRECTORY_UNTRUSTED: '目录尚未确认信任，请先确认信任。',
  DIRECTORY_UNAVAILABLE: '目录当前不可用，请检查目录或重新选择。',
  DIRECTORY_BUSY: '目录当前正被其他执行占用，请稍后重试。',
  WORKSPACE_CONFLICT: '所选目录与已有工作空间目录冲突，不能互相包含。',
  WORKSPACE_RECOVERY_REQUIRED: '回写中断，请核对已写入项后结束恢复。',
  REVISION_CONFLICT: '目录设置已更新，请刷新后重试。',
}

// Directory-specific wording stays here so settings and composer errors cannot drift from shared diagnostics.
export function formatDirectoryError(error: unknown, fallback = connectionLostMessage): string {
  const apiError = parseApiError(error)
  if (!apiError) return fallback
  return withDiagnostic(directoryErrorMessages[apiError.code] ?? apiError.message, apiError.diagnostic_id)
}

export function describeDirectoryCommandFailure(failure: CommandFailure): { rejected: string; uncertain: string } {
  return {
    rejected: failure.error ? formatDirectoryError(failure.error) : failure.message,
    uncertain: failure.message,
  }
}
