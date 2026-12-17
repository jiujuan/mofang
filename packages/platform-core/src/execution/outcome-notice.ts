// Builds the factual assistant notice stored for an unfinished turn so later turns can resume from the failure point.
import { filterSensitiveContent } from '../context/sensitive-filter.js'
import { utf8Bytes } from '../context/context-snapshot.js'

export const OUTCOME_NOTICE_MAX_BYTES = 4096

export type OutcomeNoticeState = 'Failed' | 'TimedOut' | 'Interrupted'

export interface OutcomeNoticeInput {
  state: OutcomeNoticeState
  errorCode?: string | null
  failurePhase?: string | null
  partialAnswer?: string
}

const stateLabels: Record<OutcomeNoticeState, string> = {
  Failed: '执行失败',
  TimedOut: '超时',
  Interrupted: '已停止',
}

// Keeps UTF-8 boundaries intact: slicing by code point avoids splitting a multi-byte character.
function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (utf8Bytes(text) <= maxBytes) return { text, truncated: false }
  let bytes = 0
  let index = 0
  for (const character of text) {
    const size = utf8Bytes(character)
    if (bytes + size > maxBytes) break
    bytes += size
    index += character.length
  }
  return { text: text.slice(0, index), truncated: true }
}

export function buildOutcomeNotice(input: OutcomeNoticeInput): string {
  const details = [`状态：${stateLabels[input.state]}（${input.state}）`]
  if (input.failurePhase) details.push(`阶段：${input.failurePhase}`)
  if (input.errorCode) details.push(`原因码：${input.errorCode}`)
  const header = `[本轮执行未完成] ${details.join('；')}。本轮未交付完整回答。`
  const partial = filterSensitiveContent(input.partialAnswer ?? '').trim()
  if (!partial) return `${header}\n已生成的部分内容：无。`
  const { text, truncated } = truncateUtf8(partial, OUTCOME_NOTICE_MAX_BYTES)
  return `${header}\n已生成的部分内容（供续接参考${truncated ? '，已截断' : ''}）：\n${text}`
}
