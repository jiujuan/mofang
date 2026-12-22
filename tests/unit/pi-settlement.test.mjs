import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settlePiAnswer } from '@mofang/runtime/adapters/pi-rpc/pi-settlement'
import { maxAnswerBytes } from '@mofang/runtime/adapters/contract'

const normal = text => ({
  outcome: 'normal', evidence: 'settled_with_final_answer', actual_route: null, candidate_text: text,
})
const failed = code => ({ outcome: 'failed', evidence: 'settled_with_failure', code })

test('length stop delivers accumulated text as a normal candidate when it fits the answer cap', () => {
  assert.deepEqual(settlePiAnswer({ reason: 'length', text: '已生成的长回答 😀' }), normal('已生成的长回答 😀'))
  assert.deepEqual(settlePiAnswer({ reason: 'length', text: 'x'.repeat(maxAnswerBytes) }), normal('x'.repeat(maxAnswerBytes)))
})

test('length stop without a deliverable answer remains an unrecoverable stream_incomplete', () => {
  assert.deepEqual(settlePiAnswer({ reason: 'length', text: '' }), failed('stream_incomplete'))
  assert.deepEqual(settlePiAnswer({ reason: 'length', text: '   \n\t' }), failed('stream_incomplete'))
  assert.deepEqual(settlePiAnswer({ reason: 'length', text: 'x'.repeat(maxAnswerBytes + 1) }), failed('stream_incomplete'))
  assert.deepEqual(settlePiAnswer({ reason: 'length', text: '边界', maxAnswerBytes: 2 }), failed('stream_incomplete'))
})

test('stop, error and unknown reasons keep their original settlement semantics', () => {
  assert.deepEqual(settlePiAnswer({ reason: 'stop', text: '完整回答' }), normal('完整回答'))
  assert.deepEqual(settlePiAnswer({ reason: 'stop', text: '  ' }), failed('invalid_answer'))
  assert.deepEqual(settlePiAnswer({ reason: 'stop', text: 'x'.repeat(maxAnswerBytes + 1) }), failed('invalid_answer'))
  assert.deepEqual(settlePiAnswer({ reason: 'error', text: 'opaque error body' }), failed('request_failed'))
  assert.deepEqual(settlePiAnswer({ reason: 'aborted', text: '部分' }), failed('invalid_answer'))
  assert.deepEqual(settlePiAnswer({ reason: undefined, text: '' }), failed('invalid_answer'))
})
