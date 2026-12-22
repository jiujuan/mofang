// Pure Pi continuation state machine: decides whether a length-limited answer should continue in
// the same native session, builds a continuation prompt with a tail anchor and strips repeated
// prefixes. Keeping decisions free of RPC and process lifecycle makes them deterministic to test.
export interface ContinuationOptions {
  maxAttempts?: number
  budgetMs: number
  now?: () => number
}

export interface ContinuationRound {
  reason: unknown
  text: string
}

export type ContinuationDecision =
  | { action: 'continue'; prompt: string; accumulated: string }
  | { action: 'settle'; accumulated: string }

const anchorChars = 120
const minOverlapChars = 24

function appendUnique(previous: string, next: string): string {
  if (!previous) return next
  if (next.startsWith(previous)) return next.slice(previous.length)
  // A model may repeat the tail of the previous answer; require a substantial overlap to avoid
  // dropping legitimate repeated words at a sentence boundary.
  const max = Math.min(previous.length, next.length, 2000)
  for (let length = max; length >= minOverlapChars; length -= 1) {
    if (previous.endsWith(next.slice(0, length))) return next.slice(length)
  }
  return next
}

function continuationPrompt(anchor: string): string {
  return [
    '[平台续写] 上一轮回答达到单次输出长度上限，请从断点继续输出剩余内容。',
    '要求：不要重复已输出内容；不要重新调用工具；不要复述本说明；直接接续下文。',
    '已输出末尾锚点：',
    anchor,
  ].join('\n')
}

export function createContinuation({
  maxAttempts = 2, budgetMs, now = Date.now,
}: ContinuationOptions) {
  const startedAt = now()
  let attempts = 0
  let accumulated = ''
  return {
    observe({ reason, text }: ContinuationRound): ContinuationDecision {
      accumulated += appendUnique(accumulated, text)
      if (reason !== 'length' || attempts >= maxAttempts || now() - startedAt >= budgetMs) {
        return { action: 'settle', accumulated }
      }
      attempts += 1
      return {
        action: 'continue', prompt: continuationPrompt(accumulated.slice(-anchorChars)), accumulated,
      }
    },
    get text(): string { return accumulated },
    get attempts(): number { return attempts },
  }
}
