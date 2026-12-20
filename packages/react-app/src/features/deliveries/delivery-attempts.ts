// Delivery attempt helpers shared by the delivery panel and its history rows.
import type { DeliveryTurn, DeliveryTurnAttempt } from '@mofang/contracts/public'

// Older responses may not carry the attempts list yet, so the latest attempt fields stay the fallback view.
export function deliveryAttempts(turn: DeliveryTurn): DeliveryTurnAttempt[] {
  if (turn.attempts?.length) return turn.attempts
  return [{
    attempt_no: turn.attempt_no ?? 1, execution_id: turn.execution_id, task_result: turn.task_result,
    runtime_outcome: turn.runtime_outcome, execution_state: turn.execution_state,
    failure_phase: turn.failure_phase, items: turn.items,
  }]
}

export function deliveryAttemptLabel(attempt: Pick<DeliveryTurnAttempt, 'attempt_no' | 'execution_id'>, current: boolean) {
  return `第 ${attempt.attempt_no} 次尝试 · 执行 ${attempt.execution_id} · ${current ? '当前尝试' : '历史尝试'}`
}

