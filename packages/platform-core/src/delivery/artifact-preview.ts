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

export interface PreparedPreviewText {
  text: string
  truncated: boolean
}

// Slices a UTF-16 string without leaving a dangling high surrogate at the cut.
function sliceChars(text: string, maxChars: number): string {
  let sliced = text.slice(0, maxChars)
  const last = sliced.charCodeAt(sliced.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) sliced = sliced.slice(0, -1)
  return sliced
}

// Keeps at most maxLines logical lines; the break that would start an extra line ends the slice.
function sliceLines(text: string, maxLines: number): PreparedPreviewText {
  if (!Number.isFinite(maxLines)) return { text, truncated: false }
  let line = 1
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (char !== '\r' && char !== '\n') continue
    if (char === '\r' && text[index + 1] === '\n') index++
    line++
    if (line > maxLines) return { text: text.slice(0, index - (char === '\n' && text[index - 1] === '\r' ? 1 : 0)), truncated: true }
  }
  return { text, truncated: false }
}

// Formats JSON for display while stopping at the byte or line cap instead of rejecting the preview.
function formatPreviewJsonBounded(text: string, maxLines: number, maxChars: number): PreparedPreviewText {
  let output = ''
  let lines = 1
  let depth = 0
  let inString = false
  let escaped = false
  let truncated = false
  const append = (chunk: string) => {
    const room = maxChars - output.length
    if (chunk.length <= room) {
      output += chunk
      return true
    }
    if (room > 0) output += chunk.slice(0, room)
    truncated = true
    return false
  }
  const newline = () => {
    if (lines + 1 > maxLines) {
      truncated = true
      return false
    }
    lines++
    return append('\n' + '  '.repeat(depth))
  }
  for (let index = 0; index < text.length && !truncated; index++) {
    const char = text[index]!
    if (inString) {
      if (!append(char)) break
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      if (!append(char)) break
      continue
    }
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') continue
    if (char === '{' || char === '[') {
      const close = char === '{' ? '}' : ']'
      const next = nextNonWhitespace(text, index + 1)
      if (next !== undefined && text[next] === close) {
        if (!append(char + close)) break
        index = next
        continue
      }
      depth++
      if (!append(char) || !newline()) break
      continue
    }
    if (char === '}' || char === ']') {
      depth--
      if (!newline() || !append(char)) break
      continue
    }
    if (char === ',') {
      if (!append(',') || !newline()) break
      continue
    }
    if (char === ':') {
      if (!append(': ')) break
      continue
    }
    if (!append(char)) break
  }
  return { text: output, truncated }
}

// Builds a bounded preview: over-cap content is truncated with an explicit flag, never rejected for size.
export function preparePreviewText(
  kind: ArtifactPreviewKind, raw: string, limits: Required<PreviewRenderLimits>,
): PreparedPreviewText {
  if (hasForbiddenControls(raw)) throw new PreviewProbeError('control_characters')
  const byteLimited = raw.length > limits.maxChars
  const source = byteLimited ? sliceChars(raw, limits.maxChars) : raw
  if (kind === 'json') {
    // Only a complete body can be validated as JSON; a truncated body still renders as readable layout.
    if (!byteLimited) {
      try {
        JSON.parse(raw)
      } catch {
        throw new PreviewProbeError('invalid_json')
      }
    }
    const formatted = formatPreviewJsonBounded(source, limits.maxLines, limits.maxChars)
    return { text: formatted.text, truncated: byteLimited || formatted.truncated }
  }
  const lines = sliceLines(source, limits.maxLines)
  return { text: lines.text, truncated: byteLimited || lines.truncated }
}
