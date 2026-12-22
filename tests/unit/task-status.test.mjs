import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assistantContent, taskStatusTone } from '@mofang/react-app/features/task-detail/task-progress'
import { markdownArtifactOf } from '@mofang/react-app/features/deliveries/markdown-artifact'

test('task status tone maps delivery and execution states to dot tones', () => {
  assert.equal(taskStatusTone({ execution_state: 'Succeeded', task_result: 'delivered' }), 'success')
  assert.equal(taskStatusTone({ execution_state: 'Finalizing', task_result: 'delivery_failed' }), 'danger')
  assert.equal(taskStatusTone({ execution_state: 'Running', task_result: 'pending' }), 'running')
  assert.equal(taskStatusTone({ execution_state: 'Queued', task_result: 'pending' }), 'running')
  assert.equal(taskStatusTone({ execution_state: 'Failed', task_result: 'pending' }), 'danger')
  assert.equal(taskStatusTone({ execution_state: 'TimedOut', task_result: 'pending' }), 'danger')
  assert.equal(taskStatusTone({ execution_state: 'NeedsAttention', task_result: 'pending' }), 'danger')
  assert.equal(taskStatusTone({ execution_state: 'Cancelled', task_result: 'cancelled' }), 'neutral')
  assert.equal(taskStatusTone({ execution_state: 'Interrupted', task_result: 'interrupted' }), 'neutral')
})

test('assistant content reassembles thinking and answer deltas in session order', () => {
  const frame = (event_type, payload) => ({ event: { event_type, payload } })
  const events = [
    frame('task.accepted', { execution_state: 'Queued' }),
    frame('assistant.thinking', { delta: '先分析' }),
    frame('assistant.thinking', { delta: '问题。' }),
    frame('assistant.answer', { delta: '# 标题\n\n' }),
    frame('assistant.answer', { delta: '正文' }),
  ]
  assert.deepEqual(assistantContent(events), { thinking: '先分析问题。', answer: '# 标题\n\n正文', tools: [], messages: [] })
  assert.deepEqual(assistantContent([]), { thinking: '', answer: '', tools: [], messages: [] })
})

test('assistant content groups deltas by message_id and records start/end boundaries', () => {
  const frame = (event_type, payload) => ({ event: { event_type, payload } })
  const events = [
    frame('assistant.message.start', { message_id: 'E-1-m1', channel: 'answer' }),
    frame('assistant.answer', { delta: '# 标题', message_id: 'E-1-m1' }),
    frame('assistant.answer', { delta: '\n\n正文', message_id: 'E-1-m1' }),
    frame('assistant.message.end', { message_id: 'E-1-m1', channel: 'answer' }),
    frame('assistant.message.start', { message_id: 'E-1-m1', channel: 'thinking' }),
    frame('assistant.thinking', { delta: '先分析', message_id: 'E-1-m1' }),
    frame('assistant.thinking', { delta: '问题。', message_id: 'E-1-m1' }),
    frame('assistant.message.end', { message_id: 'E-1-m1', channel: 'thinking' }),
  ]
  const result = assistantContent(events)
  assert.equal(result.answer, '# 标题\n\n正文')
  assert.equal(result.thinking, '先分析问题。')
  assert.deepEqual(result.messages, [
    { messageId: 'E-1-m1', channel: 'answer', text: '# 标题\n\n正文', started: true, ended: true },
    { messageId: 'E-1-m1', channel: 'thinking', text: '先分析问题。', started: true, ended: true },
  ])
  const legacy = events
    .filter(item => item.event.event_type === 'assistant.answer' || item.event.event_type === 'assistant.thinking')
    .map(item => ({ event: { event_type: item.event.event_type, payload: { delta: item.event.payload.delta } } }))
  const legacyResult = assistantContent(legacy)
  assert.equal(legacyResult.answer, result.answer)
  assert.equal(legacyResult.thinking, result.thinking)
  assert.deepEqual(legacyResult.messages, [])
})

test('markdown documents are selected only from verified, available Markdown artifacts', () => {
  const md = { artifact_id: 'a1', name: 'result.md', media_type: 'text/markdown', availability: 'available' }
  const text = { artifact_id: 'a2', name: 'notes.txt', media_type: 'text/plain', availability: 'available' }
  const pending = { status: 'pending', artifacts: [md] }
  const verified = { status: 'verified', artifacts: [text, md] }
  assert.equal(markdownArtifactOf({ items: [pending] }), undefined)
  assert.equal(markdownArtifactOf({ items: [pending, { status: 'verified', artifacts: [{ ...md, availability: 'expired' }] }] }), undefined)
  assert.equal(markdownArtifactOf({ items: [pending, verified] })?.artifact, md)
  assert.equal(markdownArtifactOf(undefined), undefined)
})

test('markdown documents require both the .md extension and the Markdown media type', () => {
  const verified = artifacts => ({ items: [{ status: 'verified', artifacts }] })
  const available = (artifact_id, name, media_type) => ({ artifact_id, name, media_type, availability: 'available' })
  const md = available('a1', 'result.md', 'text/markdown')
  const wrongExtension = available('a2', 'result.txt', 'text/markdown')
  const wrongMediaType = available('a3', 'result.md', 'text/plain')

  assert.equal(markdownArtifactOf(verified([wrongExtension]))?.artifact, undefined)
  assert.equal(markdownArtifactOf(verified([wrongMediaType]))?.artifact, undefined)
  assert.equal(markdownArtifactOf(verified([wrongExtension, wrongMediaType]))?.artifact, undefined)
  assert.equal(markdownArtifactOf(verified([wrongMediaType, md]))?.artifact, md)
  assert.equal(markdownArtifactOf(verified([available('a4', 'RESULT.MD', 'text/markdown')]))?.artifact.artifact_id, 'a4')
})
