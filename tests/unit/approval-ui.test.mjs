// Approval UI unit coverage: shared presentation vocabulary, approval list partitioning, audit filter/labels,
// query-key role purge and the idempotent approvals.decide command flow.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCommandFlow } from '@mofang/react-app/state/command-flow'
import {
  approvalDecisionAdapter, approvalDecisionIntent, describeApprovalFailure, formatApprovalError,
} from '@mofang/react-app/state/approval-decision'
import { queryKeys } from '@mofang/react-app/state/query-keys'
import { isRetainedRoleCacheKey } from '@mofang/react-app/state/role-cache'
import {
  approvalCountdown, approvalDecisionConsequence, approvalRiskLabels, approvalStatusDetail, approvalStatusLabels,
  approvalStatusTone, canDecideApproval, effectiveApprovalStatus, formatCountdown, reasonCodeText, remainingMs,
  toolDisplayName, toolImpactText, toolPolicyReasonText,
} from '@mofang/react-app/lib/approval-presentation'
import {
  approvalTabLabels, approvalTabs, initialApprovalTab, partitionApprovals, pendingApprovalCount, selectApproval,
} from '@mofang/react-app/features/admin/approvals/approval-list'
import {
  AUDIT_DENIED_MESSAGE, AUDIT_REDACTION_NOTE, auditEmptyMessage, auditObjectTypeLabels, auditOperationLabel,
  auditOperationOptions, auditOutcomeLabel, auditReasonLabel, auditRoleLabels, emptyAuditFilter, formatAuditTime,
  toAuditFilter,
} from '@mofang/react-app/features/admin/audit/audit-presentation'
import { defaultApprovalLevel } from '@mofang/contracts/public'
import {
  APPROVAL_LEVEL_BOUNDARY_NOTE, approvalLevelDescription, approvalLevelLabel, approvalLevelOptions,
  defaultApprovalLevelOption,
} from '@mofang/react-app/lib/approval-level'

const approval = (overrides = {}) => ({
  approval_id: 'AP-1', execution_id: 'E-1', tool_name: 'fs.write', risk_level: 'low', status: 'Pending',
  argument_summary: 'fs.write path=out/a.txt content_bytes=4', arguments_hash: 'a'.repeat(64),
  approval_level: 'auto', task_title: '生成文件', requester_id: 'U-1',
  requested_at: 1000, expires_at: 61_000, decided_at: null, decision_reason: null, revision: 1,
  ...overrides,
})
const apiError = (code, diagnostic_id = 'diag-6') => ({
  code, phase: 'platform', message: `server message ${code}`, diagnostic_id,
})
const receipt = { approval_id: 'AP-1', operation_id: 'OP-1', status: 'Approved', consumption: 'Claimed', revision: 2, decided_at: 2000 }

test('approval presentation labels cover every contract status and risk', () => {
  assert.deepEqual(Object.keys(approvalStatusLabels).sort(), [
    'Approved', 'Cancelled', 'Expired', 'Invalidated', 'Pending', 'Rejected', 'Superseded',
  ])
  assert.deepEqual(Object.keys(approvalStatusTone).sort(), Object.keys(approvalStatusLabels).sort())
  assert.deepEqual(Object.keys(approvalRiskLabels).sort(), ['high', 'low'])
  assert.deepEqual(Object.keys(toolPolicyReasonText).sort(), [
    'allowed_workspace_operation', 'approval_cancelled', 'approval_granted', 'approval_invalidated',
    'approval_rejected', 'approval_required', 'approval_timed_out', 'approval_unavailable',
    'command_not_allowed', 'credential_field_forbidden', 'default_deny', 'execution_stopped',
    'host_path_forbidden', 'invalid_arguments', 'path_outside_root', 'symlink_forbidden',
    'tool_disabled', 'tool_not_bound', 'tool_not_registered', 'worker_disconnected',
  ])
  assert.equal(reasonCodeText('command_not_allowed'), '命令不在白名单内')
  assert.equal(reasonCodeText('future_code'), 'future_code')
  assert.equal(reasonCodeText(null), '')
  assert.equal(toolDisplayName('fs.read'), '读取文件')
  assert.equal(toolDisplayName('custom.tool'), 'custom.tool')
  assert.match(toolImpactText('fs.write'), /修改工作区文件/)
  assert.match(toolImpactText('custom.tool'), /受控工具/)
})

test('countdown and expiry helpers treat deadlines as inclusive of the remaining time', () => {
  assert.equal(remainingMs(5000, 2000), 3000)
  assert.equal(remainingMs(1000, 2000), 0)
  assert.equal(formatCountdown(0), '已过期')
  assert.equal(formatCountdown(-10), '已过期')
  assert.equal(formatCountdown(999), '剩余 00:01')
  assert.equal(formatCountdown(61_000), '剩余 01:01')
  assert.equal(formatCountdown(3_661_000), '剩余 1:01:01')
  assert.equal(approvalCountdown(approval(), 1000), '剩余 01:00')
  assert.equal(approvalCountdown(approval({ status: 'Approved' }), 1000), undefined)
  assert.equal(effectiveApprovalStatus(approval(), 60_999), 'Pending')
  assert.equal(effectiveApprovalStatus(approval(), 61_000), 'Expired')
  assert.equal(effectiveApprovalStatus(approval({ status: 'Approved' }), 70_000), 'Approved')
  assert.equal(canDecideApproval(approval(), 60_999), true)
  assert.equal(canDecideApproval(approval(), 61_000), false)
  assert.equal(canDecideApproval(approval({ status: 'Rejected' }), 1000), false)
  assert.match(approvalStatusDetail(approval(), 1000), /等待本人确认/)
  assert.match(approvalStatusDetail(approval(), 61_000), /超过确认截止时间/)
  assert.match(approvalStatusDetail(approval({ status: 'Rejected', decision_reason: 'approval_rejected' }), 1000), /^已拒绝，本次操作不会执行。$/)
  assert.match(approvalStatusDetail(approval({ status: 'Rejected', decision_reason: 'approval_invalidated' }), 1000), /失效/)
  assert.match(approvalStatusDetail(approval({ status: 'Invalidated', decision_reason: 'approval_invalidated' }), 1000), /已失效/)
  assert.match(approvalDecisionConsequence('fs.write', 'approve'), /执行一次/)
  assert.match(approvalDecisionConsequence('shell.exec', 'reject'), /不会执行/)
})

test('approval list helpers partition tabs, order by deadline/decision time and fall back selection', () => {
  assert.deepEqual(approvalTabs, ['pending', 'processed'])
  assert.deepEqual(approvalTabLabels, { pending: '待我确认', processed: '已处理' })
  const items = [
    approval({ approval_id: 'AP-1', expires_at: 5000 }),
    approval({ approval_id: 'AP-2', expires_at: 3000 }),
    approval({ approval_id: 'AP-3', status: 'Rejected', requested_at: 100, decided_at: 900 }),
    approval({ approval_id: 'AP-4', status: 'Expired', requested_at: 200, decided_at: 400 }),
  ]
  const groups = partitionApprovals(items)
  assert.deepEqual(groups.pending.map(item => item.approval_id), ['AP-2', 'AP-1'])
  assert.deepEqual(groups.processed.map(item => item.approval_id), ['AP-3', 'AP-4'])
  assert.equal(pendingApprovalCount(items), 2)
  assert.equal(pendingApprovalCount([]), 0)
  assert.equal(initialApprovalTab(items, undefined), 'pending')
  assert.equal(initialApprovalTab(items, 'AP-1'), 'pending')
  assert.equal(initialApprovalTab(items, 'AP-3'), 'processed')
  assert.equal(initialApprovalTab(items, 'missing'), 'pending')
  assert.equal(selectApproval(groups.pending, 'AP-1')?.approval_id, 'AP-1')
  assert.equal(selectApproval(groups.pending, 'AP-3')?.approval_id, 'AP-2')
  assert.equal(selectApproval([], 'AP-1'), undefined)
})

test('audit filter converts local calendar days into inclusive bounds and ignores invalid input', () => {
  assert.deepEqual(toAuditFilter(emptyAuditFilter), {})
  const filter = toAuditFilter({ operation: 'approvals.decide', since: '2026-12-18', until: '2026-12-19' })
  assert.equal(filter.operation, 'approvals.decide')
  assert.equal(filter.since, new Date('2026-12-18T00:00:00.000').getTime())
  assert.equal(filter.until, new Date('2026-12-19T23:59:59.999').getTime())
  assert.deepEqual(toAuditFilter({ operation: 'Bad Op', since: '', until: 'not-a-date' }), {})
  assert.equal(auditOperationOptions[0].value, '')
  assert.equal(auditOperationLabel('approvals.decide'), 'approvals.decide · 审批决定')
  assert.equal(auditOperationLabel('custom.operation'), 'custom.operation')
  assert.equal(auditRoleLabels.System, '系统')
  assert.equal(auditOutcomeLabel('Approved'), '已批准')
  assert.equal(auditOutcomeLabel('denied'), '已拒绝')
  assert.equal(auditOutcomeLabel('unknown_outcome'), 'unknown_outcome')
  assert.equal(auditReasonLabel('approval_granted'), '已批准并允许执行一次')
  assert.equal(auditReasonLabel('grant_consumed'), '目录授权已消费')
  assert.equal(auditReasonLabel('command_not_allowed'), '命令不在白名单内')
  assert.equal(auditReasonLabel('mystery_reason'), 'mystery_reason')
  assert.equal(auditObjectTypeLabels.approval, '审批请求')
  assert.equal(formatAuditTime(new Date('2026-12-18T10:00:00Z').getTime()), new Date('2026-12-18T10:00:00Z').toLocaleString())
  assert.match(AUDIT_REDACTION_NOTE, /不包含任务正文/)
  assert.equal(auditEmptyMessage(false), '暂无审计记录。')
  assert.match(auditEmptyMessage(true), /没有匹配当前筛选条件/)
  assert.notEqual(AUDIT_DENIED_MESSAGE, auditEmptyMessage(true))
})

test('approval level selector offers three fixed levels, defaults to auto and states the hard boundary', () => {
  assert.equal(defaultApprovalLevel, 'auto')
  assert.equal(defaultApprovalLevelOption.id, defaultApprovalLevel)
  assert.deepEqual(approvalLevelOptions.map(option => option.id), ['read_only', 'auto', 'full_access'])
  assert.deepEqual(approvalLevelOptions.map(option => option.label), ['只读', '自动', '完全访问'])
  for (const option of approvalLevelOptions) {
    assert.ok(option.description.length > 0)
    assert.equal(approvalLevelLabel(option.id), option.label)
    assert.equal(approvalLevelDescription(option.id), option.description)
  }
  assert.match(APPROVAL_LEVEL_BOUNDARY_NOTE, /只决定是否需要确认/)
  assert.match(APPROVAL_LEVEL_BOUNDARY_NOTE, /不改变工具登记的硬边界/)
})

test('approval and audit query keys live outside the role-independent cache roots', () => {
  assert.deepEqual(queryKeys.approvals.list, ['approvals', 'list'])
  assert.deepEqual(queryKeys.audit.list({ operation: 'approvals.decide' }), ['audit', 'list', { operation: 'approvals.decide' }])
  assert.equal(isRetainedRoleCacheKey(queryKeys.approvals.list), false)
  assert.equal(isRetainedRoleCacheKey(queryKeys.audit.listBase), false)
  assert.equal(isRetainedRoleCacheKey(queryKeys.identity), true)
})

test('approval decision intent binds revision and argument hash and trims optional reasons', () => {
  const intent = approvalDecisionIntent(approval(), 'approve')
  assert.equal(intent.operation, 'approvals.decide')
  assert.match(intent.key, /^[0-9a-f-]{36}$/)
  assert.match(intent.requestId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(intent.input, {
    approval_id: 'AP-1', decision: 'approve', expected_revision: 1, arguments_hash: 'a'.repeat(64),
  })
  const rejected = approvalDecisionIntent(approval({ revision: 3 }), 'reject', '  参数不对  ')
  assert.equal(rejected.input.reason, '参数不对')
  assert.equal(rejected.input.decision, 'reject')
  assert.equal(rejected.input.expected_revision, 3)
  assert.equal(approvalDecisionIntent(approval(), 'reject', '   ').input.reason, undefined)
})

test('approval decision flow keeps the idempotency key, replays on reconcile and classifies failures', async () => {
  const calls = []
  const accepted = []
  let failNext = true
  const client = {
    async decideApproval(input, metadata) {
      calls.push({ input, metadata })
      if (failNext) {
        failNext = false
        throw new Error('socket closed')
      }
      return receipt
    },
  }
  const pending = []
  let requestCounter = 0
  const flow = createCommandFlow({
    ...approvalDecisionAdapter(client, (resource, intent, result) => accepted.push({ resource, intent, result })),
    newRequestId: () => `REQ-${++requestCounter}`,
    onPendingChange: (resource, intent) => pending.push([resource, intent?.key]),
  })
  const intent = approvalDecisionIntent(approval(), 'approve')
  const first = await flow.execute('AP-1', intent)
  assert.equal(first.state, 'uncertain')
  assert.deepEqual(pending, [['AP-1', intent.key]])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].metadata.idempotency_key, intent.key)

  // Reconcile replays the original key; a found receipt resolves the intent without a second send.
  const reconciled = await flow.reconcile('AP-1')
  assert.equal(reconciled.state, 'accepted')
  assert.deepEqual(reconciled.result, receipt)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].metadata.idempotency_key, intent.key)
  assert.deepEqual(pending.at(-1), ['AP-1', undefined])
  assert.equal(accepted.length, 1)
  assert.equal(accepted[0].resource, 'AP-1')
  assert.deepEqual(accepted[0].result, receipt)
})

test('a structured rejection during replay resends under the same key with a fresh request id', async () => {
  const calls = []
  const client = {
    async decideApproval(input, metadata) {
      calls.push({ input, metadata })
      if (calls.length === 1) throw new Error('socket closed')
      throw apiError('APPROVAL_EXPIRED')
    },
  }
  let requestCounter = 0
  const flow = createCommandFlow({
    ...approvalDecisionAdapter(client),
    newRequestId: () => `REQ-${++requestCounter}`,
  })
  const intent = approvalDecisionIntent(approval(), 'approve')
  const first = await flow.execute('AP-1', intent)
  assert.equal(first.state, 'uncertain')
  const reconciled = await flow.reconcile('AP-1')
  assert.equal(reconciled.state, 'error')
  assert.match(reconciled.message, /确认请求已过期/)
  assert.match(reconciled.message, /诊断编号 diag-6/)
  assert.equal(calls.length, 3)
  assert.equal(calls[2].metadata.idempotency_key, intent.key)
  assert.notEqual(calls[2].metadata.request_id, calls[0].metadata.request_id)
})

test('approval errors map platform codes to actionable wording and keep diagnostic ids', () => {
  assert.match(formatApprovalError(apiError('APPROVAL_ALREADY_DECIDED')), /已被处理.*诊断编号 diag-6/)
  assert.match(formatApprovalError(apiError('APPROVAL_INVALIDATED')), /已失效/)
  assert.match(formatApprovalError(apiError('APPROVAL_NOT_ALLOWED')), /无权处理/)
  assert.match(formatApprovalError(apiError('REVISION_CONFLICT')), /刷新后重试/)
  assert.match(formatApprovalError(apiError('SOMETHING_ELSE')), /server message SOMETHING_ELSE.*诊断编号 diag-6/)
  assert.equal(formatApprovalError(new Error('socket'), '连接中断。'), '连接中断。')
  const described = describeApprovalFailure({ error: apiError('APPROVAL_EXPIRED'), message: 'raw', uncertain: false })
  assert.match(described.rejected, /确认请求已过期/)
  assert.equal(described.uncertain, 'raw')
  assert.deepEqual(describeApprovalFailure({ error: undefined, message: '待核对', uncertain: true }), {
    rejected: '待核对', uncertain: '待核对',
  })
})
