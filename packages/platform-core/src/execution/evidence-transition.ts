// Pure mapping from Worker run reports to execution transitions, notices and evidence payloads.

import type { RuntimeEvidence, WorkerRunState } from '@mofang/contracts/internal'
import type { OutcomeNoticeState } from './outcome-notice.js'
import type { TaskTransition } from './transition.js'

export type VerifiedRunEvidence = Omit<Extract<RuntimeEvidence, { outcome: 'normal' }>, 'candidate_text'>
export interface RunEvidenceBase { now: number; eventId: string }
export interface RunNotice {
  state: OutcomeNoticeState
  errorCode?: string | null
  failurePhase?: string | null
}

export type PreStageRunDecision =
  | { kind: 'skip' } // interrupted 命令 id/generation 不匹配，applyRun 直接 return（不写 receipt）
  | {
      kind: 'resolved'
      transition?: TaskTransition | undefined
      notice?: RunNotice | undefined
      recordedEvidence: unknown // 原 evidence 或 { state: run.state }
      finalMessage?: string | undefined
    }
  | {
      kind: 'stage_candidate'
      candidate: string
      verifiedEvidence: VerifiedRunEvidence
      finalMessage?: string | undefined
    }

// Pure decision: non-normal branches resolve immediately; normal branch returns a stage request without hash or I/O.
export function planPreStageRunEvidence(input: {
  run: WorkerRunState
  execution: { state: string; stopRequestedAt: number | null; stopReason: string | null }
  generation: string
  base: RunEvidenceBase
  interrupt?: { id: string; generation: string | null } | undefined
}): PreStageRunDecision {
  const { run, execution, generation, base } = input
  const evidence = 'evidence' in run ? run.evidence : undefined
  const recordedEvidence: unknown = evidence ?? { state: run.state }
  if (evidence?.outcome === 'normal') {
    const { candidate_text: candidate, ...verified } = evidence
    return {
      kind: 'stage_candidate', candidate, verifiedEvidence: verified,
      finalMessage: candidate.trim() ? candidate : undefined,
    }
  }

  let transition: TaskTransition | undefined
  let notice: RunNotice | undefined
  if (run.state === 'running' && ['Starting', 'Recovering', 'Unknown'].includes(execution.state) &&
      execution.stopRequestedAt === null) {
    transition = { ...base, state: 'Running' }
  }
  if (evidence?.outcome === 'unknown' && execution.state !== 'Unknown') {
    transition = { ...base, state: 'Unknown', errorCode: evidence.reason }
  }
  if (evidence?.outcome === 'failed') {
    const failurePhase = evidence.evidence === 'not_started' ? 'preparation' : 'execution'
    const errorCode = 'code' in evidence ? evidence.code : evidence.evidence
    transition = { ...base, state: 'Failed', phase: failurePhase, errorCode }
    notice = { state: 'Failed', errorCode, failurePhase }
  }
  if (evidence?.outcome === 'interrupted') {
    if (!input.interrupt || input.interrupt.id !== evidence.interrupt_command_id ||
        input.interrupt.generation !== generation) return { kind: 'skip' }
    const state = execution.stopReason === 'timeout' ? 'TimedOut' : 'Interrupted'
    transition = { ...base, state }
    notice = { state }
  }
  return { kind: 'resolved', transition, notice, recordedEvidence }
}

export function candidateEvidenceBase(evidence: VerifiedRunEvidence, digest: string): Record<string, unknown> {
  return { ...evidence, candidate_sha256: digest }
}

// Post-stage pure mapping: normal staging success enters Finalizing, failure enters Failed/delivery.
export function planStagedCandidateOutcome(input: {
  verifiedEvidence: VerifiedRunEvidence
  digest: string
  base: RunEvidenceBase
  initialRecordedEvidence: Record<string, unknown>
  staged: boolean
}): { transition: TaskTransition; recordedEvidence: Record<string, unknown> } {
  if (input.staged) {
    return {
      transition: { ...input.base, state: 'Finalizing', evidence: input.verifiedEvidence },
      recordedEvidence: { ...input.initialRecordedEvidence, source_event_id: input.base.eventId },
    }
  }
  return {
    transition: { ...input.base, state: 'Failed', phase: 'delivery', errorCode: 'candidate_persistence_failed' },
    recordedEvidence: input.initialRecordedEvidence,
  }
}
