import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { PlatformError } from '../../packages/platform-core/dist/index.js'
import { buildTurnContext } from '../../packages/platform-core/dist/context/context-builder.js'
import {
  CONTEXT_LIMITS, createContextSnapshot, parseContextSnapshot, parseContextSpecJson, utf8Bytes,
} from '../../packages/platform-core/dist/context/context-snapshot.js'
import { containsSensitiveContent, filterSensitiveContent } from '../../packages/platform-core/dist/context/sensitive-filter.js'

const hash = content => createHash('sha256').update(content).digest('hex')
const now = Date.UTC(2026, 11, 15, 8, 0, 0)
const digestA = 'a'.repeat(64)
const digestB = 'b'.repeat(64)

const inputRef = (overrides = {}) => ({
  id: 'IN-1', workspaceId: 'W-1', ownerId: 'U-1', version: 2, name: 'report.csv', mediaType: 'text/csv',
  sizeBytes: 120, sha256: digestA, createdAt: now - 500, expiresAt: now + 60_000, purgedAt: null, ...overrides,
})
const artifactRef = (overrides = {}) => ({
  id: 'AR-1', taskId: 'T-1', turnId: 'U-1', executionId: 'E-1', workspaceId: 'W-1', ownerId: 'U-1',
  name: 'result.md', sha256: digestB, availability: 'available', expiresAt: null, purgedAt: null, ...overrides,
})

const baseInput = (overrides = {}) => ({
  actorId: 'U-1', instanceId: 'I-1', workspaceId: 'W-1', taskId: 'T-1',
  authVersion: 2, securityEpoch: 3, checkedAt: now, turnId: 'U-2', turnNo: 2,
  history: [
    { id: 'M-1', turnId: 'U-1', role: 'user', content: '第一轮问题', sequence: 1, createdAt: now - 1000 },
    { id: 'M-2', turnId: 'U-1', role: 'assistant', content: '第一轮回答', sequence: 2, createdAt: now - 900 },
  ],
  currentMessage: { id: 'M-3', role: 'user', content: '第二轮问题', sequence: 3, createdAt: now },
  authorizationBasis: 'local_session',
  ...overrides,
})

const errorCode = (run, code) => assert.throws(run, error => error instanceof PlatformError && error.code === code)

test('context builder orders history, fixes references and emits an immutable digestable snapshot', () => {
  const built = buildTurnContext(baseInput({
    history: [...baseInput().history].reverse(),
    inputRefs: { requested: [{ id: 'IN-1', version: 2, sha256: digestA }], records: [inputRef()] },
    artifactRefs: { requested: [{ id: 'AR-1', sha256: digestB }], records: [artifactRef()] },
  }), hash)
  const { snapshot, snapshotRecord, view } = built
  assert.equal(snapshot.schema_version, 2)
  assert.equal(snapshot.actor_id, 'U-1')
  assert.equal(snapshot.instance_id, 'I-1')
  assert.equal(snapshot.workspace_id, 'W-1')
  assert.equal(snapshot.auth_version, 2)
  assert.equal(snapshot.security_epoch, 3)
  assert.deepEqual(snapshot.history_messages, [
    { message_id: 'M-1', turn_id: 'U-1', role: 'user', sequence: 1 },
    { message_id: 'M-2', turn_id: 'U-1', role: 'assistant', sequence: 2 },
  ])
  assert.deepEqual(snapshot.input_refs, [{
    input_id: 'IN-1', version: 2, name: 'report.csv', media_type: 'text/csv', size_bytes: 120,
    sha256: digestA, expires_at: new Date(now + 60_000).toISOString(),
  }])
  assert.deepEqual(snapshot.artifact_refs, [{
    artifact_id: 'AR-1', turn_id: 'U-1', execution_id: 'E-1', name: 'result.md', sha256: digestB, availability: 'available',
  }])
  assert.deepEqual(snapshot.authorization, {
    basis: 'local_session', actor_id: 'U-1', workspace_id: 'W-1', auth_version: 2, security_epoch: 3,
    checked_at: new Date(now).toISOString(),
  })
  assert.equal(snapshotRecord.schemaVersion, 2)
  assert.equal(snapshotRecord.contentJson, JSON.stringify(snapshot))
  assert.equal(snapshotRecord.digest, hash(snapshotRecord.contentJson))
  assert.deepEqual(parseContextSnapshot(snapshotRecord, hash), snapshot)
  assert.equal(view.schema_version, 2)
  assert.equal(view.turn_id, 'U-2')
  assert.equal(view.turn_no, 2)
  assert.equal(view.snapshot_digest, snapshotRecord.digest)
  assert.deepEqual(view.messages.map(message => [message.message_id, message.role, message.sequence]), [
    ['M-1', 'user', 1], ['M-2', 'assistant', 2], ['M-3', 'user', 3],
  ])
  assert.equal(view.current_message_id, 'M-3')
  assert.equal(Object.isFrozen(view), true)
  assert.equal(Object.isFrozen(view.messages), true)
  assert.equal(Object.isFrozen(view.messages[0]), true)
  assert.equal(Object.isFrozen(view.snapshot), true)
  assert.equal(Object.isFrozen(view.snapshot.history_messages), true)
  assert.equal(Object.isFrozen(view.authorization), true)
  assert.throws(() => { view.messages.push({}) }, TypeError)
  assert.equal(snapshotRecord.contentJson.includes('第一轮问题'), false)
  assert.equal(snapshotRecord.contentJson.includes('第二轮问题'), false)
  assert.equal(snapshotRecord.contentJson.includes('第一轮回答'), false)
  assert.equal(snapshotRecord.contentJson.includes('credential'), false)
})

test('sensitive filtering keeps credentials and host paths out of snapshots and redacts the model view', () => {
  const secretText = '分析 /Users/example/private.csv 与 C:\\Users\\example\\secret.txt，凭证 sk-test-ABC123456789 和 Bearer token-abcdef123456'
  assert.equal(containsSensitiveContent(secretText), true)
  assert.equal(containsSensitiveContent('普通中文说明与 report.csv'), false)
  const filtered = filterSensitiveContent(secretText)
  for (const secret of ['/Users/example/private.csv', 'C:\\Users\\example\\secret.txt', 'sk-test-ABC123456789', 'token-abcdef123456']) {
    assert.equal(filtered.includes(secret), false, secret)
  }
  assert.match(filtered, /\[REDACTED_PATH\]/)
  assert.match(filtered, /\[REDACTED\]/)

  const built = buildTurnContext(baseInput({
    history: [
      { id: 'M-1', turnId: 'U-1', role: 'user', content: '历史 sk-test-HISTORY999999 与 /home/example/a.txt', sequence: 1, createdAt: now - 1000 },
    ],
    currentMessage: { id: 'M-2', role: 'user', content: secretText, sequence: 3, createdAt: now },
  }), hash)
  assert.equal(built.snapshotRecord.contentJson.includes('sk-test-'), false)
  assert.equal(built.snapshotRecord.contentJson.includes('/Users/'), false)
  assert.equal(built.snapshotRecord.contentJson.includes('C:\\Users'), false)
  const contents = built.view.messages.map(message => message.content).join('\n')
  assert.equal(contents.includes('sk-test-'), false)
  assert.equal(contents.includes('token-abcdef123456'), false)
  assert.equal(contents.includes('/Users/'), false)
  assert.equal(contents.includes('/home/'), false)
  assert.match(contents, /分析 \[REDACTED_PATH\]/)
})

test('context over-limit is rejected explicitly and boundary sizes are preserved without truncation', () => {
  const history = count => Array.from({ length: count }, (_, index) => ({
    id: 'M-' + index, turnId: 'U-' + (index + 1), role: 'user', content: '消息' + index, sequence: index + 1, createdAt: now - 1000 + index,
  }))
  errorCode(() => buildTurnContext(baseInput({
    history: history(CONTEXT_LIMITS.historyMessages + 1),
    currentMessage: { id: 'M-current', role: 'user', content: '继续', sequence: CONTEXT_LIMITS.historyMessages + 2, createdAt: now },
  }), hash), 'CONTEXT_LIMIT_EXCEEDED')
  const boundary = buildTurnContext(baseInput({
    history: history(CONTEXT_LIMITS.historyMessages),
    currentMessage: { id: 'M-current', role: 'user', content: '继续', sequence: CONTEXT_LIMITS.historyMessages + 1, createdAt: now },
  }), hash)
  assert.equal(boundary.snapshot.history_messages.length, CONTEXT_LIMITS.historyMessages)
  assert.equal(boundary.view.messages.length, CONTEXT_LIMITS.historyMessages + 1)

  const inputs = Array.from({ length: CONTEXT_LIMITS.inputRefs + 1 }, (_, index) => ({
    id: 'IN-' + index, workspaceId: 'W-1', ownerId: 'U-1', version: 1, name: 'file' + index + '.csv',
    mediaType: 'text/csv', sizeBytes: 1, sha256: digestA, createdAt: now - 1000, expiresAt: now + 1000, purgedAt: null,
  }))
  errorCode(() => buildTurnContext(baseInput({
    inputRefs: { requested: inputs.map(record => ({ id: record.id })), records: inputs },
  }), hash), 'CONTEXT_LIMIT_EXCEEDED')

  const artifacts = Array.from({ length: CONTEXT_LIMITS.artifactRefs + 1 }, (_, index) => artifactRef({ id: 'AR-' + index }))
  errorCode(() => buildTurnContext(baseInput({
    artifactRefs: { requested: artifacts.map(record => ({ id: record.id })), records: artifacts },
  }), hash), 'CONTEXT_LIMIT_EXCEEDED')

  errorCode(() => buildTurnContext(baseInput({
    currentMessage: { id: 'M-3', role: 'user', content: 'x'.repeat(CONTEXT_LIMITS.messageBytes + 1), sequence: 3, createdAt: now },
  }), hash), 'CONTEXT_LIMIT_EXCEEDED')
  assert.equal(utf8Bytes('a中'), 4)
})

test('input references must match version, digest, owner, workspace and validity', () => {
  const build = (record, request = { id: 'IN-1' }) => () => buildTurnContext(baseInput({
    inputRefs: { requested: [request], records: record ? [record] : [] },
  }), hash)
  assert.equal(build(inputRef(), { id: 'IN-1', version: 2, sha256: digestA.toUpperCase() })().snapshot.input_refs[0].input_id, 'IN-1')
  const invalid = [
    [null, undefined],
    [inputRef({ expiresAt: now }), undefined],
    [inputRef({ expiresAt: now - 1 }), undefined],
    [inputRef({ purgedAt: now - 10 }), undefined],
    [inputRef({ ownerId: 'U-2' }), undefined],
    [inputRef({ workspaceId: 'W-2' }), undefined],
    [inputRef(), { id: 'IN-1', version: 3 }],
    [inputRef(), { id: 'IN-1', sha256: digestB }],
    [inputRef({ name: '/Users/example/private.csv' }), undefined],
    [inputRef({ name: 'sk-test-ABC123456789.csv' }), undefined],
    [inputRef({ sha256: 'not-a-digest' }), undefined],
    [inputRef({ version: 0 }), undefined],
    [inputRef({ sizeBytes: -1 }), undefined],
  ]
  for (const [record, request] of invalid) {
    errorCode(build(record, request ?? { id: 'IN-1' }), 'INPUT_REF_UNAVAILABLE')
  }
  const duplicate = inputRef()
  errorCode(() => buildTurnContext(baseInput({
    inputRefs: { requested: [{ id: 'IN-1' }, { id: 'IN-1' }], records: [duplicate] },
  }), hash), 'INPUT_REF_UNAVAILABLE')
})

test('artifact references must belong to a prior turn and stay available with matching digest', () => {
  const build = (record, request = { id: 'AR-1' }) => () => buildTurnContext(baseInput({
    artifactRefs: { requested: [request], records: record ? [record] : [] },
  }), hash)
  assert.equal(build(artifactRef(), { id: 'AR-1', sha256: digestB.toUpperCase() })().snapshot.artifact_refs[0].availability, 'available')
  const invalid = [
    [null, undefined],
    [artifactRef({ availability: 'quarantined' }), undefined],
    [artifactRef({ availability: 'unavailable' }), undefined],
    [artifactRef({ availability: 'expired' }), undefined],
    [artifactRef({ purgedAt: now - 10 }), undefined],
    [artifactRef({ expiresAt: now }), undefined],
    [artifactRef({ taskId: 'T-2' }), undefined],
    [artifactRef({ ownerId: 'U-2' }), undefined],
    [artifactRef({ workspaceId: 'W-2' }), undefined],
    [artifactRef({ turnId: 'U-2' }), undefined],
    [artifactRef({ turnId: 'U-9' }), undefined],
    [artifactRef(), { id: 'AR-1', sha256: digestA }],
    [artifactRef({ name: '/Users/example/result.md' }), undefined],
    [artifactRef({ name: 'api_key=secret-value' }), undefined],
    [artifactRef({ sha256: 'short' }), undefined],
  ]
  for (const [record, request] of invalid) {
    errorCode(build(record, request ?? { id: 'AR-1' }), 'ARTIFACT_UNAVAILABLE')
  }
  const duplicate = artifactRef()
  errorCode(() => buildTurnContext(baseInput({
    artifactRefs: { requested: [{ id: 'AR-1' }, { id: 'AR-1' }], records: [duplicate] },
  }), hash), 'ARTIFACT_UNAVAILABLE')
})

test('snapshot parsing verifies version and digest while keeping v1 snapshots readable', () => {
  const built = buildTurnContext(baseInput(), hash)
  assert.deepEqual(createContextSnapshot(built.snapshot, hash), built.snapshotRecord)
  assert.equal(parseContextSpecJson(built.snapshotRecord.contentJson).schema_version, 2)
  assert.throws(() => parseContextSnapshot({ ...built.snapshotRecord, digest: hash('tampered') }, hash),
    error => error instanceof PlatformError && error.code === 'INTERNAL_ERROR')
  assert.throws(() => parseContextSnapshot({ ...built.snapshotRecord, schemaVersion: 1 }, hash),
    error => error instanceof PlatformError && error.code === 'INTERNAL_ERROR')
  assert.throws(() => parseContextSnapshot({ ...built.snapshotRecord, schemaVersion: 3 }, hash),
    error => error instanceof PlatformError && error.code === 'INTERNAL_ERROR')
  assert.throws(() => parseContextSnapshot({ ...built.snapshotRecord, contentJson: '{bad' }, hash),
    error => error instanceof PlatformError && error.code === 'INTERNAL_ERROR')
  assert.throws(() => parseContextSpecJson('{"schema_version":2}'),
    error => error instanceof PlatformError && error.code === 'INTERNAL_ERROR')

  const v1 = {
    actor_id: 'U-1', instance_id: 'I-1', workspace_id: 'W-1', auth_version: 1, security_epoch: 1, input_refs: [],
  }
  const v1Json = JSON.stringify(v1)
  assert.deepEqual(parseContextSnapshot({ schemaVersion: 1, contentJson: v1Json, digest: hash(v1Json) }, hash), v1)
  assert.deepEqual(parseContextSpecJson(v1Json), v1)
})
