import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { createRpcDecoder } from '../../packages/runtime/dist/adapters/pi-rpc/rpc-client.js'

test('decodes JSONL across split UTF-8 and multiple records, including future event types', () => {
  const records = []
  const decoder = createRpcDecoder(record => records.push(record))
  const first = { type: 'message_end', message: '中文 😀' }
  const next = { type: 'future.event' }
  const data = Buffer.from(JSON.stringify(first) + '\r\n\n' + JSON.stringify(next) + '\n')
  const split = data.indexOf(Buffer.from('😀')) + 2
  decoder.push(data.subarray(0, split))
  assert.deepEqual(records, [])
  decoder.push(data.subarray(split))
  decoder.finish()
  assert.deepEqual(records, [first, next])
})

test('rejects invalid UTF-8, bad known frames, partial EOF, oversize lines and total overflow', () => {
  for (const line of ['{', '{"type":"response","success":true}', '{"type":"agent_settled"}']) {
    assert.throws(() => createRpcDecoder(() => {}).push(Buffer.from(line + '\n')), /invalid_rpc_/)
  }
  assert.throws(() => createRpcDecoder(() => {}).push(Buffer.from([0xc3, 10])), /utf-8/i)
  const partial = createRpcDecoder(() => {})
  partial.push(Buffer.from('{"type":"future.event"}'))
  assert.throws(() => partial.finish(), /rpc_incomplete_line/)
  assert.throws(() => createRpcDecoder(() => {}, 3).push(Buffer.from('1234')), /rpc_line_limit/)
  const total = createRpcDecoder(() => {}, 10, 5)
  total.push(Buffer.from('\n\n\n'))
  assert.throws(() => total.push(Buffer.from('\n\n\n')), /rpc_output_limit/)
})
