import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  authorizeTaskContext, contextAuthorization, verifyContextAuthorization,
} from '../../packages/platform-core/dist/context/context-authorization.js'
import { buildTurnContext } from '../../packages/platform-core/dist/context/context-builder.js'

const hash = content => createHash('sha256').update(content).digest('hex')
const now = Date.UTC(2026, 11, 15, 8, 0, 0)
const facts = {
  actorId: 'U-1', instanceId: 'I-1', workspaceId: 'W-1', authVersion: 2, securityEpoch: 3, ownedWorkspace: true,
}
const session = {
  instanceId: 'I-1', actorId: 'U-1', credentialRef: 'credential-secret-ref', authVersion: 2, securityEpoch: 3,
}
const account = {
  instanceId: 'I-1', actorId: 'U-1', credentialRef: 'credential-secret-ref', status: 'active',
  roles: ['Member'], activeRole: 'Member', revision: 1, authVersion: 2, securityEpoch: 3,
}
const snapshot = () => buildTurnContext({
  actorId: 'U-1', instanceId: 'I-1', workspaceId: 'W-1', taskId: 'T-1',
  authVersion: 2, securityEpoch: 3, checkedAt: now, turnId: 'U-1', turnNo: 1,
  history: [], currentMessage: { id: 'M-1', role: 'user', content: '目标', sequence: 1, createdAt: now },
}, hash).snapshot

test('authorization facts bind snapshot identity, versions, workspace ownership and basis', () => {
  const spec = snapshot()
  assert.equal(verifyContextAuthorization(spec, facts), true)
  const tampered = [
    [{ ...spec, actor_id: 'U-2' }, facts],
    [{ ...spec, instance_id: 'I-2' }, facts],
    [{ ...spec, workspace_id: 'W-2' }, facts],
    [{ ...spec, auth_version: 1 }, facts],
    [{ ...spec, security_epoch: 2 }, facts],
    [{ ...spec, authorization: { ...spec.authorization, actor_id: 'U-2' } }, facts],
    [{ ...spec, authorization: { ...spec.authorization, workspace_id: 'W-2' } }, facts],
    [{ ...spec, authorization: { ...spec.authorization, auth_version: 1 } }, facts],
    [{ ...spec, authorization: { ...spec.authorization, security_epoch: 2 } }, facts],
    [{ ...spec, authorization: { ...spec.authorization, basis: 'grant' } }, facts],
    [spec, { ...facts, ownedWorkspace: false }],
    [spec, { ...facts, actorId: 'U-2' }],
    [spec, { ...facts, instanceId: 'I-2' }],
    [spec, { ...facts, workspaceId: 'W-2' }],
    [spec, { ...facts, authVersion: 1 }],
    [spec, { ...facts, securityEpoch: 2 }],
  ]
  for (const [candidate, candidateFacts] of tampered) {
    assert.equal(verifyContextAuthorization(candidate, candidateFacts), false)
  }
  assert.equal(verifyContextAuthorization({ ...spec, authorization: { ...spec.authorization, basis: 'ownership' } }, facts), true)

  const v1 = {
    actor_id: 'U-1', instance_id: 'I-1', workspace_id: 'W-1', auth_version: 2, security_epoch: 3, input_refs: [],
  }
  assert.equal(verifyContextAuthorization(v1, facts), true)
  assert.equal(verifyContextAuthorization({ ...v1, actor_id: 'U-2' }, facts), false)
  assert.equal(verifyContextAuthorization({ ...v1, workspace_id: 'W-2' }, facts), false)
  assert.equal(verifyContextAuthorization({ ...v1, auth_version: 1 }, facts), false)
  assert.equal(verifyContextAuthorization({ ...v1, security_epoch: 2 }, facts), false)
  assert.equal(verifyContextAuthorization(v1, { ...facts, ownedWorkspace: false }), false)

  assert.deepEqual(contextAuthorization({
    actorId: 'U-1', workspaceId: 'W-1', authVersion: 2, securityEpoch: 3, checkedAt: now,
  }), {
    basis: 'local_session', actor_id: 'U-1', workspace_id: 'W-1', auth_version: 2, security_epoch: 3,
    checked_at: new Date(now).toISOString(),
  })
  assert.equal(contextAuthorization({
    actorId: 'U-1', workspaceId: 'W-1', authVersion: 2, securityEpoch: 3, checkedAt: now, basis: 'ownership',
  }).basis, 'ownership')
})

test('task context authorization rejects forged, stale, malformed and revoked sessions', () => {
  const spec = snapshot()
  const row = { task: { ownerId: 'U-1', workspaceId: 'W-1' }, contextJson: JSON.stringify(spec) }
  const tx = {
    identity: { account: () => account },
    workspaces: { findOwned: (actorId, workspaceId) => actorId === 'U-1' && workspaceId === 'W-1' ? { id: workspaceId } : undefined },
  }
  assert.equal(authorizeTaskContext(tx, row, session), true)
  assert.equal(authorizeTaskContext(tx, { ...row, contextJson: JSON.stringify({ ...spec, actor_id: 'U-2' }) }, session), false)
  assert.equal(authorizeTaskContext(tx, { ...row, contextJson: JSON.stringify({ ...spec, authorization: { ...spec.authorization, basis: 'grant' } }) }, session), false)
  assert.equal(authorizeTaskContext(tx, { ...row, contextJson: JSON.stringify({ ...spec, workspace_id: 'W-2' }) }, session), false)
  assert.equal(authorizeTaskContext(tx, { ...row, contextJson: '{}' }, session), false)
  assert.equal(authorizeTaskContext(tx, { ...row, contextJson: '{bad' }, session), false)
  assert.equal(authorizeTaskContext(tx, { ...row, task: { ownerId: 'U-2', workspaceId: 'W-1' } }, session), false)
  assert.equal(authorizeTaskContext(tx, row, { ...session, securityEpoch: 4 }), false)
  assert.equal(authorizeTaskContext(tx, row, { ...session, authVersion: 3 }), false)
  assert.equal(authorizeTaskContext(tx, row, { ...session, credentialRef: 'other' }), false)
  assert.equal(authorizeTaskContext({
    identity: { account: () => ({ ...account, status: 'disabled' }) },
    workspaces: tx.workspaces,
  }, row, session), false)
  assert.equal(authorizeTaskContext({
    identity: { account: () => account },
    workspaces: { findOwned: () => undefined },
  }, row, session), false)
})
