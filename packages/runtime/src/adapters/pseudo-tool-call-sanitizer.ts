// Engine-independent sanitizer for pseudo tool-call markup leaked into stored partial output.
// Its only concern is stripping DSML call markup; unrelated text is returned unchanged.

// A DSML call block starts at `calls` and ends at its closing tag or at the end of the text.
// Unclosed blocks consume the remainder so embedded shell commands are not left as prose.
const dsmlCallClose = '</[｜|]{2}DSML[｜|]{2}\\s*calls\\s*>'
const dsmlCallBlock = new RegExp(`<[｜|]{2}DSML[｜|]{2}\\s*calls\\b[^>]*>[\\s\\S]*?(?:${dsmlCallClose}|$)`, 'gi')
const dsmlTag = /<\/?[｜|]{2}DSML[｜|]{2}[^>]*>/gi

const omittedPlaceholder = '（已省略工具调用标记）'

export function stripPseudoToolCalls(text: string): string {
  const withoutCalls = text.replace(dsmlCallBlock, omittedPlaceholder)
  const withoutTags = withoutCalls.replace(dsmlTag, '')
  if (withoutTags === text) return text
  return withoutTags.replace(/\n{3,}/g, '\n\n').trim()
}
