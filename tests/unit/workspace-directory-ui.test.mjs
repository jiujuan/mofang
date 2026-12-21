// V211-T03 unit coverage: directory query keys, role-cache purge, command registry, status/error
// wording, grant expiry helpers and directory command-flow reconciliation.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCommandFlow } from '@mofang/react-app/state/command-flow'
import { directoryCommandOperations } from '@mofang/react-app/state/command-flow'
import { queryKeys } from '@mofang/react-app/state/query-keys'
import { isRetainedRoleCacheKey } from '@mofang/react-app/state/role-cache'
import {
  directoryKindLabels, directoryTrustLabels, directoryTrustNotice, directoryTrustTone, isolationPolicyLabels,
  isolationPolicyNotices, queueWaitLabel, queueWaitNotice, workspaceDirectoryHint,
} from '@mofang/react-app/lib/status-presentation'
import { describeDirectoryCommandFailure, formatDirectoryError } from '@mofang/react-app/lib/command-error'
import {
  formatDirectoryGrantExpiry, isDirectoryGrantExpired,
} from '@mofang/react-app/features/workspaces/directory-grant'
import { suggestWorkspaceName } from '@mofang/react-app/features/workspaces/workspace-name'

const directory = (overrides = {}) => ({
  directory_id: 'D-1', display_name: '客户资料', kind: 'selected', trust: 'trusted',
  isolation_policy: 'parallel', resolved_mode: 'staging', revision: 2, ...overrides,
})
const apiError = (code, extra = {}) => ({
  code, phase: 'platform', message: '平台拒绝了请求。', diagnostic_id: 'diag-dir', ...extra,
})

test('directory query keys are registered under the workspace cache and purged on role switch', () => {
  assert.deepEqual(queryKeys.workspaceDirectory('W-3'), ['workspaces', 'directory', 'W-3'])
  assert.equal(isRetainedRoleCacheKey(queryKeys.workspaceDirectory('W-3')), false)
  assert.equal(isRetainedRoleCacheKey(queryKeys.workspacesList), false)
  assert.deepEqual([...directoryCommandOperations], [
    'workspaces.bindDirectory', 'workspaces.trustDirectory', 'workspaces.setIsolationPolicy',
  ])
})

test('directory presentation labels and task hints cover every trust, kind and policy state', () => {
  assert.deepEqual(Object.keys(directoryTrustLabels).sort(), ['missing', 'trusted', 'unavailable', 'untrusted'])
  assert.deepEqual(Object.keys(directoryKindLabels).sort(), ['default', 'selected'])
  assert.deepEqual(Object.keys(isolationPolicyLabels).sort(), ['parallel', 'serial'])
  assert.deepEqual(Object.keys(isolationPolicyNotices).sort(), ['parallel', 'serial'])
  assert.match(isolationPolicyNotices.serial, /同一物理目录/)
  assert.match(isolationPolicyNotices.serial, /确认后才回写/)
  assert.match(isolationPolicyNotices.parallel, /两个任务/)
  assert.match(queueWaitLabel({ reason: 'directory_busy', scope: 'directory' }), /同目录/)
  assert.match(queueWaitNotice({ reason: 'directory_busy', scope: 'directory' }), /排队.*取消/)
  assert.match(queueWaitLabel({ reason: 'rate_limited', scope: 'route', cooldown_until: '2026-12-21T02:01:00.000Z' }),
    /冷却/)
  assert.match(queueWaitNotice({ reason: 'quota_exhausted', scope: 'account', cooldown_until: '2026-12-21T02:01:00.000Z' }),
    /预计恢复于/)
  assert.equal(directoryTrustTone('trusted'), 'success')
  assert.equal(directoryTrustTone('untrusted'), 'running')
  assert.equal(directoryTrustTone('missing'), 'danger')
  assert.equal(directoryTrustTone('unavailable'), 'danger')
  for (const trust of ['trusted', 'untrusted', 'missing', 'unavailable']) {
    assert.ok(directoryTrustNotice(trust).length > 0)
    const hint = workspaceDirectoryHint(directory({ trust }))
    assert.ok(hint?.includes('客户资料'))
  }
  assert.match(workspaceDirectoryHint(directory({ trust: 'untrusted' })), /确认信任/)
  assert.match(workspaceDirectoryHint(directory({ trust: 'missing' })), /恢复目录或重新选择/)
  assert.match(workspaceDirectoryHint(directory({ trust: 'unavailable' })), /重新选择目录/)
  assert.equal(workspaceDirectoryHint(undefined), undefined)
})

test('directory errors use shared diagnostics and map platform codes to actionable wording', () => {
  const expired = formatDirectoryError(apiError('DIRECTORY_GRANT_INVALID'))
  assert.match(expired, /目录授权已过期或无效，请重新选择目录。/)
  assert.match(expired, /诊断编号 diag-dir/)
  assert.match(formatDirectoryError(apiError('WORKSPACE_CONFLICT')), /不能互相包含/)
  assert.match(formatDirectoryError(apiError('REVISION_CONFLICT')), /请刷新后重试/)
  assert.match(formatDirectoryError(apiError('DIRECTORY_UNAVAILABLE')), /目录当前不可用/)
  assert.match(formatDirectoryError(apiError('DIRECTORY_BUSY')), /目录当前正被其他执行占用/)
  assert.equal(formatDirectoryError(new Error('socket closed'), '备用文案。'), '备用文案。')
  assert.match(formatDirectoryError(apiError('INTERNAL_ERROR')), /平台拒绝了请求/)

  const rejected = describeDirectoryCommandFailure({
    error: apiError('DIRECTORY_GRANT_INVALID'), message: 'raw', uncertain: false,
  })
  assert.match(rejected.rejected, /目录授权已过期或无效/)
  assert.equal(rejected.uncertain, 'raw')
  const uncertain = describeDirectoryCommandFailure({ error: undefined, message: '结果待核对。', uncertain: true })
  assert.equal(uncertain.rejected, '结果待核对。')
  assert.equal(uncertain.uncertain, '结果待核对。')
})

test('suggested workspace names use the directory name, stay valid and avoid duplicates', () => {
  assert.equal(suggestWorkspaceName('客户资料', []), '客户资料')
  assert.equal(suggestWorkspaceName('  客户资料  ', ['其他空间']), '客户资料')
  assert.equal(suggestWorkspaceName('客户资料', ['客户资料']), '客户资料 (2)')
  assert.equal(suggestWorkspaceName('客户资料', ['客户资料', '客户资料 (2)']), '客户资料 (3)')
  assert.equal(suggestWorkspaceName('客户资料', ['  客户资料  ']), '客户资料 (2)')
  assert.equal(suggestWorkspaceName('bad\u0000name', []), 'badname')
  assert.equal(suggestWorkspaceName('   ', []), '工作空间')
  const long = '长'.repeat(80)
  const suggested = suggestWorkspaceName(long, [long.slice(0, 64)])
  assert.equal(suggested.length <= 64, true)
  assert.match(suggested, / \(2\)$/)
  assert.equal(suggested.length, 64)
  assert.equal(suggestWorkspaceName('长'.repeat(80), []).length, 64)
  // A directory name that already ends with a suffix-like suffix still gets a distinct name.
  assert.equal(suggestWorkspaceName('项目 (2)', ['项目 (2)']), '项目 (2) (2)')
})

test('grant expiry helpers treat malformed timestamps as expired and format valid times', () => {
  const now = Date.parse('2026-12-21T02:00:00.000Z')
  assert.equal(isDirectoryGrantExpired({ expires_at: '2026-12-21T02:00:00.000Z' }, now), true)
  assert.equal(isDirectoryGrantExpired({ expires_at: '2026-12-21T02:05:00.000Z' }, now), false)
  assert.equal(isDirectoryGrantExpired({ expires_at: 'not-a-date' }, now), true)
  assert.equal(typeof formatDirectoryGrantExpiry('2026-12-21T02:05:00.000Z'), 'string')
  assert.equal(formatDirectoryGrantExpiry('not-a-date'), 'not-a-date')
})

test('directory bind flow reconciles a lost reply under the original key and resends only after a verified miss', async () => {
  const sends = []
  const lookups = []
  let requestId = 0
  let lost = true
  let committed = false
  const flow = createCommandFlow({
    newRequestId: () => `req-${++requestId}`,
    lookup: async intent => {
      lookups.push({ operation: intent.operation, key: intent.key })
      return committed
        ? { found: true, result: { workspace_id: 'W-3', revision: 2, directory: directory({ trust: 'untrusted' }) } }
        : { found: false }
    },
    send: async (intent, metadata) => {
      sends.push({ intent, metadata })
      if (lost) {
        lost = false
        committed = true
        throw apiError('PLATFORM_TIMEOUT', { next_action: 'lookup_request' })
      }
      return { workspace_id: 'W-3', revision: 2, directory: directory({ trust: 'untrusted' }) }
    },
    describeFailure: describeDirectoryCommandFailure,
  })
  const intent = {
    operation: 'workspaces.bindDirectory', key: 'bind-key', requestId: 'client-1',
    workspaceId: 'W-3', expectedRevision: 1, grantId: 'grant-17',
  }
  const first = await flow.execute('W-3', intent)
  assert.equal(first.state, 'uncertain')
  assert.equal(sends.length, 1)
  assert.equal(sends[0].metadata.idempotency_key, 'bind-key')
  const reconciled = await flow.reconcile('W-3')
  assert.equal(reconciled.state, 'accepted')
  assert.equal(reconciled.result.directory.trust, 'untrusted')
  assert.deepEqual(lookups, [{ operation: 'workspaces.bindDirectory', key: 'bind-key' }])
  assert.equal(sends.length, 1, 'a found receipt must not resend the bind')

  // A verified miss keeps the idempotency key and advances only the request id.
  const resendSends = []
  const resend = createCommandFlow({
    newRequestId: () => `req-${++requestId}`,
    lookup: async () => ({ found: false }),
    send: async (command, metadata) => {
      resendSends.push({ intent: command, metadata })
      if (resendSends.length === 1) throw new Error('socket closed')
      return { workspace_id: 'W-3', revision: 2, directory: directory({ trust: 'untrusted' }) }
    },
    describeFailure: describeDirectoryCommandFailure,
  })
  await resend.execute('W-3', { ...intent, requestId: 'client-2' })
  const resent = await resend.reconcile('W-3')
  assert.equal(resent.state, 'accepted')
  assert.equal(resendSends[0].metadata.idempotency_key, 'bind-key')
  assert.equal(resendSends[1].metadata.idempotency_key, 'bind-key')
  assert.equal(resendSends[0].metadata.request_id, 'client-2')
  assert.notEqual(resendSends[1].metadata.request_id, 'client-2')
})
