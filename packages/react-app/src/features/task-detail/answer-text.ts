// Middle-column answer source selection: keeps live streamed text visible while a turn is running,
// and falls back to the verified assistant message or document only after the turn settles.
export interface AnswerTextInput {
  clarification?: { text?: string | null } | null | undefined
  assistantMessage?: string | undefined
  streamAnswer: string
  documentText?: string | undefined
  isLatest: boolean
  running: boolean
}

export function resolveAnswerText({
  clarification, assistantMessage, streamAnswer, documentText, isLatest, running,
}: AnswerTextInput): string {
  if (clarification) {
    const text = clarification.text ?? ''
    return assistantMessage && assistantMessage !== text ? assistantMessage : streamAnswer
  }
  // A stale result.md from a retry or an earlier delivery must never overwrite in-flight deltas.
  if (running) return streamAnswer
  return assistantMessage ?? (isLatest ? documentText : undefined) ?? streamAnswer
}
