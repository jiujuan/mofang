import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { buildOutcomeNotice, OUTCOME_NOTICE_MAX_BYTES } from '../../packages/platform-core/dist/execution/outcome-notice.js'
import {
  codexInputForPlan, continuationGuidance, isContinuationIntent, piPromptForPlan, translateTurnContext,
} from '../../packages/runtime/dist/adapters/context.js'

const contextOf = messages => ({
  schema_version: 2, turn_id: 'T-2', turn_no: 2, snapshot_digest: 'a'.repeat(64),
  snapshot: { schema_version: 2, actor_id: 'U-1', instance_id: 'I-1', workspace_id: 'W-1',
    auth_version: 1, security_epoch: 1, history_messages: [], input_refs: [], artifact_refs: [],
    authorization: { basis: 'local_session', actor_id: 'U-1', workspace_id: 'W-1',
      auth_version: 1, security_epoch: 1, checked_at: new Date(0).toISOString() } },
  messages, current_message_id: messages.at(-1).message_id, input_refs: [], artifact_refs: [], authorization: null,
})

const planOf = context => ({ runtime: 'pi', runtime_profile_id: 'P-1', route: 'r', model_binding_id: 'B-1', goal: '写报告', context })

const unfinishedHistory = [
  { message_id: 'M-1', turn_id: 'T-1', role: 'user', kind: 'answer', sequence: 1, content: '写报告' },
  { message_id: 'M-2', turn_id: 'T-1', role: 'assistant', kind: 'outcome_notice', sequence: 2,
    content: '[本轮执行未完成] 状态：执行失败（Failed）；原因码：stream_incomplete。\n已生成的部分内容：第一部分' },
  { message_id: 'M-3', turn_id: 'T-2', role: 'user', kind: 'answer', sequence: 3, content: '继续' },
]

test('outcome notices describe the failure, filter sensitive text and truncate partial output', () => {
  const notice = buildOutcomeNotice({
    state: 'Failed', errorCode: 'stream_incomplete', failurePhase: 'execution',
    partialAnswer: '已写一半 sk-test-SECRET123456789 与 /Users/example/a.txt',
  })
  assert.match(notice, /^\[本轮执行未完成\] 状态：执行失败（Failed）；阶段：execution；原因码：stream_incomplete。/)
  assert.match(notice, /已生成的部分内容/)
  assert.match(notice, /已写一半/)
  assert.equal(notice.includes('sk-test-SECRET123456789'), false)
  assert.equal(notice.includes('/Users/example/a.txt'), false)

  const empty = buildOutcomeNotice({ state: 'Interrupted' })
  assert.match(empty, /状态：已停止（Interrupted）/)
  assert.match(empty, /已生成的部分内容：无。/)

  const huge = buildOutcomeNotice({ state: 'TimedOut', partialAnswer: '汉'.repeat(4000) })
  assert.match(huge, /已截断/)
  const partial = huge.split('\n').at(-1)
  assert.ok(Buffer.byteLength(partial) <= OUTCOME_NOTICE_MAX_BYTES)
  assert.equal(partial.includes('\uFFFD'), false)
  assert.match(partial, /^汉+$/)
})

test('continuation intent matches short resume phrases only', () => {
  for (const phrase of ['继续', '请继续', '继续吧', '继续。', '继续刚才的任务', '接着做', '往下', 'Continue', 'please continue']) {
    assert.equal(isContinuationIntent(phrase), true, phrase)
  }
  for (const phrase of ['继续帮我改写第二段', '继续之前的问题并补充数据', 'please continue with details', '停止', '']) {
    assert.equal(isContinuationIntent(phrase), false, phrase)
  }
})

test('adapters label unfinished history and add resume guidance only for a continue instruction after a notice', () => {
  const context = contextOf(unfinishedHistory)
  const prompt = piPromptForPlan(planOf(context))
  assert.equal(prompt, [
    '[user]\n写报告',
    '[assistant · 本轮未完成]\n' + unfinishedHistory[1].content,
    '[平台说明] 上一轮执行未完成，用户要求继续。请基于上方记录的失败原因和已生成内容接着完成，不要从零重新开始或重复已完成步骤。',
    '继续',
  ].join('\n\n'))
  assert.deepEqual(codexInputForPlan(planOf(context)).map(item => item.text), [
    '[user]\n写报告',
    '[assistant · 本轮未完成]\n' + unfinishedHistory[1].content,
    '[平台说明] 上一轮执行未完成，用户要求继续。请基于上方记录的失败原因和已生成内容接着完成，不要从零重新开始或重复已完成步骤。',
    '继续',
  ])

  // A completed answer ends the failure chain, so a later continue carries no failure guidance.
  const completed = contextOf([
    unfinishedHistory[0],
    { message_id: 'M-2', turn_id: 'T-1', role: 'assistant', kind: 'answer', sequence: 2, content: '已完成回答' },
    unfinishedHistory[2],
  ])
  assert.equal(continuationGuidance(translateTurnContext(completed).history, translateTurnContext(completed).current), undefined)
  assert.equal(piPromptForPlan(planOf(completed)), '[user]\n写报告\n\n[assistant]\n已完成回答\n\n继续')

  // A detailed message keeps the notice label but gets no platform guidance.
  const detailed = contextOf([
    ...unfinishedHistory.slice(0, 2),
    { message_id: 'M-3', turn_id: 'T-2', role: 'user', kind: 'answer', sequence: 3, content: '继续帮我改写第二段' },
  ])
  const detailedPrompt = piPromptForPlan(planOf(detailed))
  assert.match(detailedPrompt, /\[assistant · 本轮未完成\]/)
  assert.equal(detailedPrompt.includes('[平台说明]'), false)
})
