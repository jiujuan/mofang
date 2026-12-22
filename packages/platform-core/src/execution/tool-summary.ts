// Tool call redaction helpers: strip control characters and sensitive content from names and summaries.
import { filterSensitiveContent } from '../context/sensitive-filter.js'

/** Replaces control characters with spaces so raw tool input cannot inject terminal or log control codes. */
export function stripControlCharacters(text: string): string {
  let result = ''
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    result += code <= 0x1f || code === 0x7f ? ' ' : text[index]
  }
  return result
}

/** Normalizes a worker-reported tool name before it is matched against the policy snapshot or written to events. */
export function normalizeToolName(value: string): string {
  return stripControlCharacters(value).trim().slice(0, 128) || 'unknown'
}

/** Redacts and truncates a tool summary so arguments, results and errors never leak credentials or file bodies. */
export function sanitizeToolSummary(text: string, max = 1024): string {
  return stripControlCharacters(filterSensitiveContent(text)).trim().slice(0, max)
}
