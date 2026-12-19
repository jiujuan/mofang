// Controlled attachment helpers: upload error classification, safe merging and expiry/format presentation.
import { attachmentLimits, type InputRef } from '@mofang/contracts/public'
import { parseApiError, withDiagnostic } from '../../lib/command-error.js'

export interface AttachmentProblem {
  code: string
  message: string
}

const inputErrorTitles: Record<string, string> = {
  INPUT_NAME_CONFLICT: '附件重名',
  INPUT_TOO_MANY: '附件数量超限',
  INPUT_TOO_LARGE: '附件大小超限',
  INPUT_UNSUPPORTED_TYPE: '附件类型不支持',
  INPUT_INVALID: '附件无效',
  INPUT_REF_UNAVAILABLE: '附件已过期或不可用',
  CONTEXT_LIMIT_EXCEEDED: '上下文超过上限',
}

export function describeInputError(error: unknown): AttachmentProblem {
  const apiError = parseApiError(error)
  if (!apiError) return { code: 'NETWORK', message: '无法连接本机平台，请稍后重试上传。' }
  const { code, message, diagnostic_id, field_errors: fields } = apiError
  const title = inputErrorTitles[code]
  const detail = fields?.length ? '（' + fields.map(item => item.field + '：' + item.code).join('，') + '）' : ''
  return { code, message: withDiagnostic((title ? title + '：' : '') + message + detail, diagnostic_id) }
}

// Rejects same-name attachments locally and keeps previously accepted references intact when a later one conflicts.
export function mergeInputRefs(current: readonly InputRef[], incoming: readonly InputRef[]): {
  refs: InputRef[]
  problem?: AttachmentProblem
} {
  const names = new Set(current.map(ref => ref.name))
  const added: InputRef[] = []
  for (const ref of incoming) {
    if (names.has(ref.name)) {
      return {
        refs: [...current, ...added],
        problem: {
          code: 'INPUT_NAME_CONFLICT',
          message: `附件重名：已存在名为 ${ref.name} 的附件，请改名或先移除已添加的附件。`,
        },
      }
    }
    names.add(ref.name)
    added.push(ref)
  }
  if (current.length + added.length > attachmentLimits.maxCount) {
    return { refs: [...current], problem: { code: 'INPUT_TOO_MANY', message: '附件数量超过上限，请移除部分附件后重试。' } }
  }
  return { refs: [...current, ...added] }
}

export function removeInputRef(current: readonly InputRef[], inputId: string) {
  return current.filter(ref => ref.input_id !== inputId)
}

export function formatInputBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function isInputExpired(ref: Pick<InputRef, 'expires_at'>, now = Date.now()) {
  return Date.parse(ref.expires_at) <= now
}

export function describeInputRef(ref: InputRef) {
  return `${ref.media_type} · ${formatInputBytes(ref.size_bytes)} · 有效至 ${new Date(ref.expires_at).toLocaleString()}`
}
