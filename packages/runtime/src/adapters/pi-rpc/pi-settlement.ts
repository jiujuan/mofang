// Pure Pi settlement decision: converts a native stop reason and accumulated assistant text into
// authoritative runtime evidence. Keeping it separate from RPC and process lifecycle lets the
// length fallback be verified without a Pi process, and only unrecoverable truncation stays a failure.
import { Buffer } from 'node:buffer'
import type { RuntimeEvidence } from '@mofang/contracts/internal'
import { maxAnswerBytes, settledFailure } from '../contract.js'

export interface PiAnswerSettlement {
  reason: unknown
  text: string
  maxAnswerBytes?: number
}

export function settlePiAnswer({
  reason, text, maxAnswerBytes: limit = maxAnswerBytes,
}: PiAnswerSettlement): RuntimeEvidence {
  if (reason === 'error') return settledFailure('request_failed')
  const deliverable = text.trim().length > 0 && Buffer.byteLength(text) <= limit
  if (reason === 'length') {
    // A length stop with accumulated text is a bounded answer, not a failed execution: the Host
    // stages it as candidate_text so the user receives everything generated so far.
    return deliverable
      ? { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: text }
      : settledFailure('stream_incomplete')
  }
  if (reason === 'stop' && deliverable) {
    return { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: text }
  }
  return settledFailure('invalid_answer')
}
