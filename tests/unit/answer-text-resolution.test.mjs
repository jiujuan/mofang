import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveAnswerText } from '@mofang/react-app/features/task-detail/answer-text'

test('running turns always show the streamed answer, never a stale document preview', () => {
  assert.equal(resolveAnswerText({
    streamAnswer: '逐字增长中', documentText: '上一轮残留的整篇文档', assistantMessage: '旧回答',
    isLatest: true, running: true,
  }), '逐字增长中')
  assert.equal(resolveAnswerText({
    streamAnswer: '', documentText: '上一轮残留的整篇文档', assistantMessage: undefined,
    isLatest: true, running: true,
  }), '')
})

test('settled turns prefer the verified message, then the latest document, then streamed text', () => {
  assert.equal(resolveAnswerText({
    streamAnswer: '流式', documentText: '文档全文', assistantMessage: '已核验回答',
    isLatest: true, running: false,
  }), '已核验回答')
  assert.equal(resolveAnswerText({
    streamAnswer: '流式', documentText: '文档全文', assistantMessage: undefined,
    isLatest: true, running: false,
  }), '文档全文')
  assert.equal(resolveAnswerText({
    streamAnswer: '流式', documentText: '文档全文', assistantMessage: undefined,
    isLatest: false, running: false,
  }), '流式')
  assert.equal(resolveAnswerText({
    streamAnswer: '流式', documentText: undefined, assistantMessage: undefined,
    isLatest: true, running: false,
  }), '流式')
})

test('clarification keeps its existing precedence over streamed text', () => {
  assert.equal(resolveAnswerText({
    clarification: { text: '请补充信息' }, assistantMessage: '上一条助手说明', streamAnswer: '流式',
    isLatest: true, running: false,
  }), '上一条助手说明')
  assert.equal(resolveAnswerText({
    clarification: { text: '请补充信息' }, assistantMessage: '请补充信息', streamAnswer: '流式',
    isLatest: true, running: false,
  }), '流式')
})
