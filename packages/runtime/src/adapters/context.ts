// Engine-independent context translation: adapters translate TurnContextView instead of rebuilding prompts.
import type { ContextViewMessage, TurnContextView, WorkerCommand } from '@mofang/contracts/internal'

export type StartPlan = Extract<WorkerCommand, { command: 'start' }>['plan']

export interface TranslatedTurnContext {
  history: readonly ContextViewMessage[]
  current: ContextViewMessage | undefined
}

// The current message is identified by id; malformed or legacy views fall back to the last message.
export function translateTurnContext(context: TurnContextView): TranslatedTurnContext {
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

function legacyPrompt(plan: StartPlan): string {
  return plan.instructions ? plan.goal + '\n\n' + plan.instructions : plan.goal
}

// Pi RPC accepts a single prompt string, so prior turns are rendered as a role-labelled transcript.
export function piPromptForPlan(plan: StartPlan): string {
  if (!plan.context) return legacyPrompt(plan)
  const { history, current } = translateTurnContext(plan.context)
  if (!current) return legacyPrompt(plan)
  if (!history.length) return current.content
  return [
    ...history.map(message => `[${message.role}]\n${message.content}`),
    current.content,
  ].join('\n\n')
}

// Codex App Server accepts structured turn input items; prior turns are supplied as labelled text items.
export function codexInputForPlan(plan: StartPlan): { type: 'text'; text: string }[] {
  if (!plan.context) return [{ type: 'text', text: legacyPrompt(plan) }]
  const { history, current } = translateTurnContext(plan.context)
  if (!current) return [{ type: 'text', text: legacyPrompt(plan) }]
  return [
    ...history.map(message => ({ type: 'text' as const, text: `[${message.role}]\n${message.content}` })),
    { type: 'text' as const, text: current.content },
  ]
}
