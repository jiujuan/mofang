// Pure streaming Markdown stabilizer: closes half-written fences, inline code, emphasis and partial
// table delimiters for display only. Stored and delivered text are never modified.
const fenceLine = /^ {0,3}(`{3,}|~{3,})/
const closeFenceLine = /^ {0,3}(`{3,}|~{3,})\s*$/
const partialDelimiter = /^ {0,3}\|?[\s:|-]*$/
const validDelimiter = /^ {0,3}\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/

interface OpenMarkers {
  inlineCode: number
  bold: number
  italic: number
  boldUnder: number
  italicUnder: number
}

function scanInlineLine(line: string, markers: OpenMarkers): void {
  for (let index = 0; index < line.length;) {
    const char = line[index]
    if (char === '`') {
      let count = 0
      while (line[index] === '`') {
        count += 1
        index += 1
      }
      if (markers.inlineCode === 0) markers.inlineCode = count
      else if (count === markers.inlineCode) markers.inlineCode = 0
      continue
    }
    if (markers.inlineCode === 0) {
      if (line.startsWith('**', index)) {
        markers.bold += 1
        index += 2
        continue
      }
      if (line.startsWith('__', index) && (index === 0 || !/\w/.test(line[index - 1] ?? ''))) {
        markers.boldUnder += 1
        index += 2
        continue
      }
      if (char === '*') markers.italic += 1
      if (char === '_' && (index === 0 || !/\w/.test(line[index - 1] ?? ''))) markers.italicUnder += 1
    }
    index += 1
  }
}

export function stabilizeStreamingMarkdown(text: string, streaming = true): string {
  if (!streaming || !text) return text
  const lines = text.split('\n')
  const last = lines.at(-1) ?? ''
  // A half-typed GFM delimiter row makes the whole table flash from paragraph to table.
  if (last.includes('|') && partialDelimiter.test(last) && /[-:]/.test(last) && !validDelimiter.test(last)) lines.pop()

  let fence: { char: string; count: number } | undefined
  const markers: OpenMarkers = { inlineCode: 0, bold: 0, italic: 0, boldUnder: 0, italicUnder: 0 }
  for (const line of lines) {
    if (fence) {
      const close = closeFenceLine.exec(line)?.[1]
      if (close && close[0] === fence.char && close.length >= fence.count) fence = undefined
      continue
    }
    const open = fenceLine.exec(line)?.[1]
    if (open) {
      fence = { char: open.charAt(0), count: open.length }
      continue
    }
    scanInlineLine(line, markers)
  }
  const visible = lines.join('\n')
  if (fence) return visible + (visible.endsWith('\n') ? '' : '\n') + fence.char.repeat(fence.count)

  let tail = ''
  if (markers.inlineCode > 0) tail += '`'.repeat(markers.inlineCode)
  if (markers.bold % 2 === 1) tail += '**'
  else if (markers.italic % 2 === 1) tail += '*'
  if (markers.boldUnder % 2 === 1) tail += '__'
  else if (markers.italicUnder % 2 === 1) tail += '_'
  return visible + tail
}
