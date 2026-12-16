import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  contextSourceSummary, shortDigest,
} from '../../packages/react-app/dist/features/task-detail/task-progress.js'

const digest = 'c'.repeat(64)

test('shortDigest keeps full short values and truncates long digests with an ellipsis', () => {
  assert.equal(shortDigest(digest), 'cccccccccccc…')
  assert.equal(shortDigest(digest, 8), 'cccccccc…')
  assert.equal(shortDigest('abc'), 'abc')
  assert.equal(shortDigest('c'.repeat(12)), 'c'.repeat(12))
  assert.equal(shortDigest('c'.repeat(13)), 'c'.repeat(12) + '…')
})

test('contextSourceSummary reports snapshot version, reference counts and authorization without bodies', () => {
  const v2 = contextSourceSummary({
    schema_version: 2,
    history_messages: [{ message_id: 'M-1', turn_id: 'U-1', role: 'user', sequence: 1 }],
    input_refs: [{ input_id: 'IN-1' }],
    artifact_refs: [{ artifact_id: 'AR-1' }, { artifact_id: 'AR-2' }],
    authorization: { basis: 'local_session', auth_version: 2, security_epoch: 3 },
  })
  assert.deepEqual(v2, {
    version: '快照 v2',
    counts: '历史消息 1 · 附件 1 · 产物 2',
    authorization: '授权 local_session',
  })

  const v1 = contextSourceSummary({
    schema_version: 1, history_messages: [], input_refs: [], artifact_refs: [], authorization: null,
  })
  assert.deepEqual(v1, {
    version: '快照 v1',
    counts: '历史消息 0 · 附件 0 · 产物 0',
    authorization: '无授权依据',
  })
})
