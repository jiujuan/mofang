// Pure unit tests for run evidence to execution transition mapping without SQLite or staging I/O.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  candidateEvidenceBase, planPreStageRunEvidence, planStagedCandidateOutcome,
} from '@mofang/platform-core/execution/evidence-transition'

const base = { now: 1_797_210_000_000, eventId: 'evt-1' }
const generation = 'gen-1'
const route = 'agnes-cn/agnes-2.5-flash'

function exec(overrides = {}) {
  return { state: 'Starting', stopRequestedAt: null, stopReason: null, ...overrides }
}

function pre(input) {
  return planPreStageRunEvidence({ generation, base, ...input })
}

test('running reports transition to Running only from Starting/Recovering/Unknown without a stop request', () => {
  for (const state of ['Starting', 'Recovering', 'Unknown']) {
    const decision = pre({ run: { state: 'running' }, execution: exec({ state }) })
    assert.deepEqual(decision, {
      kind: 'resolved',
      transition: { ...base, state: 'Running' },
      notice: undefined,
      recordedEvidence: { state: 'running' },
    })
  }
  for (const execution of [
    exec({ state: 'Running' }),
    exec({ state: 'Starting', stopRequestedAt: base.now - 10, stopReason: 'user_request' }),
  ]) {
    const decision = pre({ run: { state: 'running' }, execution })
    assert.equal(decision.kind, 'resolved')
    assert.equal(decision.transition, undefined)
    assert.equal(decision.notice, undefined)
    assert.deepEqual(decision.recordedEvidence, { state: 'running' })
  }
  for (const state of ['preparing', 'starting', 'interrupting']) {
    const decision = pre({ run: { state }, execution: exec({ state: 'Preparing' }) })
    assert.equal(decision.transition, undefined)
    assert.deepEqual(decision.recordedEvidence, { state })
  }
})

test('unknown outcome transitions to Unknown with reason unless already Unknown, without notice', () => {
  const run = {
    state: 'unknown', last_trusted_at: null,
    evidence: { outcome: 'unknown', evidence: 'unconfirmed', reason: 'connection_lost' },
  }
  const changed = pre({ run, execution: exec({ state: 'Running' }) })
  assert.deepEqual(changed.transition, { ...base, state: 'Unknown', errorCode: 'connection_lost' })
  assert.equal(changed.notice, undefined)
  assert.deepEqual(changed.recordedEvidence, run.evidence)

  const same = pre({ run, execution: exec({ state: 'Unknown' }) })
  assert.equal(same.transition, undefined)
  assert.equal(same.notice, undefined)
  assert.deepEqual(same.recordedEvidence, run.evidence)
})

test('failed outcome distinguishes preparation/execution phases and codes with notice', () => {
  const notStarted = {
    outcome: 'failed', evidence: 'not_started', code: 'runtime_unavailable',
  }
  const prep = pre({
    run: { state: 'finished', evidence: notStarted }, execution: exec({ state: 'Preparing' }),
  })
  assert.deepEqual(prep.transition, { ...base, state: 'Failed', phase: 'preparation', errorCode: 'runtime_unavailable' })
  assert.deepEqual(prep.notice, { state: 'Failed', errorCode: 'runtime_unavailable', failurePhase: 'preparation' })
  assert.equal(prep.finalMessage, undefined)
  assert.deepEqual(prep.recordedEvidence, notStarted)

  const settled = { outcome: 'failed', evidence: 'settled_with_failure', code: 'model_unavailable' }
  const execFail = pre({
    run: { state: 'finished', evidence: settled }, execution: exec({ state: 'Running' }),
  })
  assert.deepEqual(execFail.transition, {
    ...base, state: 'Failed', phase: 'execution', errorCode: 'model_unavailable',
  })
  assert.deepEqual(execFail.notice, { state: 'Failed', errorCode: 'model_unavailable', failurePhase: 'execution' })

  const exited = { outcome: 'failed', evidence: 'owned_process_exited', exit_code: 1, signal: null }
  const exitedDecision = pre({ run: { state: 'finished', evidence: exited }, execution: exec({ state: 'Running' }) })
  assert.deepEqual(exitedDecision.transition, {
    ...base, state: 'Failed', phase: 'execution', errorCode: 'owned_process_exited',
  })
  assert.equal(exitedDecision.notice.errorCode, 'owned_process_exited')
})

test('interrupted outcome checks interrupt command id and generation and maps timeout stop reason', () => {
  const evidence = {
    outcome: 'interrupted', evidence: 'settled_aborted', interrupt_command_id: 'cmd-int-1',
  }
  const run = { state: 'finished', evidence }
  const timedOut = pre({
    run, execution: exec({ state: 'Interrupting', stopReason: 'timeout' }),
    interrupt: { id: 'cmd-int-1', generation },
  })
  assert.deepEqual(timedOut.transition, { ...base, state: 'TimedOut' })
  assert.deepEqual(timedOut.notice, { state: 'TimedOut' })
  assert.deepEqual(timedOut.recordedEvidence, evidence)

  const interrupted = pre({
    run, execution: exec({ state: 'Running', stopReason: 'user_request' }),
    interrupt: { id: 'cmd-int-1', generation },
  })
  assert.deepEqual(interrupted.transition, { ...base, state: 'Interrupted' })
  assert.deepEqual(interrupted.notice, { state: 'Interrupted' })

  for (const interrupt of [
    undefined,
    { id: 'cmd-other', generation },
    { id: 'cmd-int-1', generation: 'gen-other' },
  ]) {
    assert.deepEqual(pre({ run, execution: exec({ state: 'Running' }), interrupt }), { kind: 'skip' })
  }
})

test('normal outcome staging keeps untrimmed finalMessage on stage failure and pins evidence payload shape', () => {
  const evidence = {
    outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route, candidate_text: '  完整回答 🧪\n',
  }
  const decision = pre({ run: { state: 'finished', evidence }, execution: exec({ state: 'Running' }) })
  assert.equal(decision.kind, 'stage_candidate')
  const verified = { outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: route }
  assert.deepEqual(decision.verifiedEvidence, verified)
  assert.equal(decision.candidate, evidence.candidate_text)
  assert.equal(decision.finalMessage, evidence.candidate_text)

  const digest = 'c'.repeat(64)
  const initialRecordedEvidence = candidateEvidenceBase(decision.verifiedEvidence, digest)
  assert.deepEqual(initialRecordedEvidence, { ...verified, candidate_sha256: digest })

  const staged = planStagedCandidateOutcome({
    verifiedEvidence: decision.verifiedEvidence, digest, base, initialRecordedEvidence, staged: true,
  })
  assert.deepEqual(staged.transition, { ...base, state: 'Finalizing', evidence: verified })
  assert.deepEqual(staged.recordedEvidence, { ...initialRecordedEvidence, source_event_id: base.eventId })

  const failed = planStagedCandidateOutcome({
    verifiedEvidence: decision.verifiedEvidence, digest, base, initialRecordedEvidence, staged: false,
  })
  assert.deepEqual(failed.transition, {
    ...base, state: 'Failed', phase: 'delivery', errorCode: 'candidate_persistence_failed',
  })
  assert.deepEqual(failed.recordedEvidence, initialRecordedEvidence)
  assert.equal('source_event_id' in failed.recordedEvidence, false)
  assert.equal('candidate_text' in failed.recordedEvidence, false)
  assert.equal(decision.finalMessage, evidence.candidate_text)
})
