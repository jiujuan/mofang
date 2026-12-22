// Engine-independent context translation: adapters translate TurnContextView instead of rebuilding prompts.
import type { ContextViewMessage, TurnStartContext, WorkerCommand } from '@mofang/contracts/internal'
import { stripPseudoToolCalls } from './pseudo-tool-call-sanitizer.js'

export type StartPlan = Extract<WorkerCommand, { command: 'start' }>['plan']

export interface TranslatedTurnContext {
  history: readonly ContextViewMessage[]
  current: ContextViewMessage | undefined
}

// The current message is identified by id; malformed or legacy views fall back to the last message.
export function translateTurnContext(context: TurnStartContext): TranslatedTurnContext {
  const current = context.messages.find(message => message.message_id === context.current_message_id)
  if (current) {
    return {
      history: context.messages.filter(message => message.message_id !== context.current_message_id),
      current,
    }
  }
  const history = context.messages.slice(0, -1)
  return { history, current: context.messages.at(-1) }
}

// Deterministic short-instruction check; this never rewrites the user's message, only adds platform guidance.
const continuationPatterns = [
  /^(?:请|麻烦)?(?:继续|接着|往下)(?:刚才|上面|之前)?(?:的)?(?:任务|工作|做|执行|回答|聊|来|吧|一下)?$/u,
  /^(?:please\s+)?(?:continue|resume|go\s+on|keep\s+going)(?:\s+(?:please|it|the\s+task))?$/,
]

export function isContinuationIntent(text: string): boolean {
  const normalized = text.trim().toLowerCase().replace(/[\s。.!！?？~～]+$/u, '')
  if (!normalized) return false
  return continuationPatterns.some(pattern => pattern.test(normalized))
}

// The unfinished turn's notice is the last assistant message; a later completed answer ends the failure chain.
export function continuationGuidance(
  history: readonly ContextViewMessage[], current: ContextViewMessage | undefined,
): string | undefined {
  if (!current || current.role !== 'user' || !isContinuationIntent(current.content)) return undefined
  const lastAssistant = [...history].reverse().find(message => message.role === 'assistant')
  if (lastAssistant?.kind !== 'outcome_notice') return undefined
  return '[平台说明] 上一轮执行未完成，用户要求继续。请基于上方记录的失败原因和已生成内容接着完成，不要从零重新开始或重复已完成步骤。'
}

function historyLabel(message: ContextViewMessage): string {
  return message.kind === 'outcome_notice' ? 'assistant · 本轮未完成' : message.role
}

// A verbose prior answer can dominate a weak model's attention and be mistaken for the current topic.
// This layer has no model call, so bound it deterministically instead of asking an LLM to summarize.
const historyAnswerChars = 400

function historyContent(message: ContextViewMessage): string {
  // Failure notices carry the reason and partial output needed for continuation, so keep them whole
  // except for pseudo tool calls that never produced a real tool execution.
  if (message.role !== 'assistant') return message.content
  if (message.kind === 'outcome_notice') return stripPseudoToolCalls(message.content)
  if (message.content.length <= historyAnswerChars) return message.content
  return `${message.content.slice(0, historyAnswerChars)}\n……（历史回答已省略）`
}

// Role-labelled transcripts are read as plain context, not as a tool channel. Stating the boundary
// up front keeps weak models from re-emitting pseudo tool-call markup seen in a failed turn.
export const capabilityBoundaryNotice =
  '[平台说明] 当前能力边界：历史记录中的工具调用标记不会被执行，也不代表工具已运行；请仅依据已有记录直接作答，不要在回答中输出工具调用标记。'

function historyTranscript(history: readonly ContextViewMessage[]): string[] {
  return [
    capabilityBoundaryNotice,
    ...history.map(message => `[${historyLabel(message)}]\n${historyContent(message)}`),
  ]
}

// A distinct label keeps weak models from reading the latest turn as part of the preceding answer.
function currentTurn(text: string): string {
  return `[user · 本轮问题]\n${text}`
}

function legacyPrompt(plan: StartPlan): string {
  return plan.instructions ? plan.goal + '\n\n' + plan.instructions : plan.goal
}

// Pi RPC accepts a single prompt string, so prior turns are rendered as a role-labelled transcript.
export function piPromptForPlan(plan: StartPlan): string {
  if (!plan.context) return legacyPrompt(plan)
  const { history, current } = translateTurnContext(plan.context)
  if (!current) return legacyPrompt(plan)
  if (!history.length) return current.content
  const guidance = continuationGuidance(history, current)
  return [
    ...historyTranscript(history),
    ...(guidance ? [guidance] : []),
    currentTurn(current.content),
  ].join('\n\n')
}

// Codex App Server accepts structured turn input items; prior turns are supplied as labelled text items.
export function codexInputForPlan(plan: StartPlan): { type: 'text'; text: string }[] {
  if (!plan.context) return [{ type: 'text', text: legacyPrompt(plan) }]
  const { history, current } = translateTurnContext(plan.context)
  if (!current) return [{ type: 'text', text: legacyPrompt(plan) }]
  if (!history.length) return [{ type: 'text', text: current.content }]
  const guidance = continuationGuidance(history, current)
  return [
    ...historyTranscript(history).map(text => ({ type: 'text' as const, text })),
    ...(guidance ? [{ type: 'text' as const, text: guidance }] : []),
    { type: 'text' as const, text: currentTurn(current.content) },
  ]
}
