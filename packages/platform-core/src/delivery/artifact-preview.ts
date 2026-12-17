// Bounded preview preparation for delivered text artifacts: kind probing, content checks and JSON layout.
import { artifactPreviewKindFor, type ArtifactPreviewKind } from '@mofang/contracts/public'

export class PreviewProbeError extends Error {}
export class PreviewLimitError extends Error {}

// Matches the public preview text cap so formatted output always satisfies the response schema.
const defaultPreviewMaxChars = 1024 * 1024

// C0 controls other than tab, line feed and carriage return mark binary or otherwise unsafe text.
function hasForbiddenControls(text: string) {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) return true
  }
  return false
}

export function previewKindFor(name: string, mediaType: string): ArtifactPreviewKind | undefined {
  return artifactPreviewKindFor(name, mediaType)
}

export function previewLineCount(text: string): number {
  let lines = 1
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char === '\r') {
      lines++
      if (text[index + 1] === '\n') index++
    } else if (char === '\n') lines++
  }
  return lines
}

function nextNonWhitespace(text: string, from: number) {
  let index = from
  while (index < text.length) {
    const char = text[index]
    if (char !== ' ' && char !== '\t' && char !== '\n' && char !== '\r') return index
    index++
  }
  return undefined
}

export interface PreviewRenderLimits {
  maxLines?: number
  maxChars?: number
}

// Re-indents valid JSON without re-serializing values, so big integers, duplicate keys and escapes stay exact.
export function formatPreviewJson(text: string, limits: PreviewRenderLimits = {}): string {
  const maxLines = limits.maxLines ?? Number.POSITIVE_INFINITY
  const maxChars = limits.maxChars ?? defaultPreviewMaxChars
  let output = ''
  let lines = 1
  let depth = 0
  let inString = false
  let escaped = false
  const append = (chunk: string) => {
    output += chunk
    if (output.length > maxChars) throw new PreviewLimitError('too_large')
  }
  const newline = () => {
    lines++
    // Stop before deep nesting can expand indentation into an oversized response.
    if (lines > maxLines) throw new PreviewLimitError('too_many_lines')
    append('\n' + '  '.repeat(depth))
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (inString) {
      append(char)
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      append(char)
      continue
    }
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') continue
    if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']'
      const next = nextNonWhitespace(text, index + 1)
      if (next !== undefined && text[next] === close) {
        append(char + close)
        index = next
        continue
      }
      depth++
      append(char)
      newline()
      continue
    }
    if (char === '}' || char === ']') {
      depth--
      newline()
      append(char)
      continue
    }
    if (char === ',') {
      append(',')
      newline()
      continue
    }
    if (char === ':') {
      append(': ')
      continue
    }
    append(char)
  }
  return output
}

// Content probing rejects binary controls and invalid JSON before any body reaches the viewer.
export function renderPreviewText(kind: ArtifactPreviewKind, raw: string, limits: PreviewRenderLimits = {}): string {
  if (hasForbiddenControls(raw)) throw new PreviewProbeError('control_characters')
  if (kind !== 'json') return raw
  try {
    JSON.parse(raw)
  } catch {
    throw new PreviewProbeError('invalid_json')
  }
  return formatPreviewJson(raw, limits)
}
