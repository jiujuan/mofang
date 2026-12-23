import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  agentRuntimeLabel, agentStatusLabels, agentToolLabel, approvalModeLabels, formatTimeoutSeconds,
  missingFieldLabels, networkPolicyLabels,
} from '@mofang/react-app/features/admin/agents/agent-labels'
import {
  agentFieldSelector, firstFieldError, focusAgentField, focusTargetForField, planFieldErrors,
} from '@mofang/react-app/features/admin/agents/agent-field-target'
import {
  AGENT_PERMISSION_REASON, AGENT_WORKBENCH_REASON, agentCountByStatus, agentLifecycleActionForDetail,
  agentRowAccess, agentRowView, defaultAgentListFilter, engineFilterOf, filterAgentSummaries,
} from '@mofang/react-app/features/admin/agents/agent-list-model'
import {
  describeAgentCommandFailure, describeAgentError, describeAgentFieldErrors, serverFieldMessage,
} from '@mofang/react-app/features/admin/agents/agent-errors'
import {
  addDeliveryRow, buildPublishChecklist, buildSaveBlockers, buildSaveDraftInput, canDiscardExistingDraft,
  cloneAgentName, conflictRefreshIdentity, createEditorSeed, defaultEditorValues, deliverySpecItems,
  disableConfirmMessage, editorValuesEqual, enableConfirmMessage, findMatchingRuntimeProfile,
  firstChecklistErrorTarget, nextPublishVersionNo, parseTimeoutSeconds, publishSuccessNotice,
  removeDeliveryRow, runtimeProfileMatches, summarizeEditorValues, summarizeReleaseConfig,
  toRuntimeProfileDraft, toggleToolSelection, updateDeliveryRow, valuesFromDraft, valuesFromRelease,
} from '@mofang/react-app/features/admin/agents/agent-editor-model'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

const memberCaps = ['workbench.use', 'agents.read', 'approval.confirm', 'identity.switch']
const builderCaps = ['workbench.use', 'agents.read', 'agents.manage', 'approval.confirm', 'identity.switch']
const adminCaps = [
  'agents.read', 'agents.manage', 'runtime.manage', 'audit.read',
  'approval.confirm', 'approval.review', 'identity.switch', 'identity.manage',
]
const approverCaps = ['approval.review', 'approval.confirm', 'identity.switch']

const tools = [
  { tool_id: 'fs.read', name: '读取文件', status: 'enabled', risk_level: 'low' },
  { tool_id: 'fs.write', name: '写入文件', status: 'enabled', risk_level: 'low' },
  { tool_id: 'shell.exec', name: '执行白名单命令', status: 'enabled', risk_level: 'high' },
  { tool_id: 'fs.off', name: '停用工具', status: 'disabled', risk_level: 'low' },
]

const modelPolicy = (overrides = {}) => ({
  model_policy_version_id: 'model-v1',
  label: '默认模型引用',
  version_no: 1,
  status: 'enabled',
  default_binding_id: 'ds41',
  candidates: [{
    id: 'ds41',
    selection: {
      provider: 'deepseek', provider_label: 'DeepSeek', model: 'deepseek-flash',
      model_label: 'DeepSeek-V4.1-Flash', route: 'deepseek/deepseek-flash',
    },
  }],
  ...overrides,
})

const profileOption = (id, overrides = {}) => ({
  profile_version_id: id,
  label: 'Pi 运行配置',
  version_no: 1,
  status: 'enabled',
  config: {
    profile_version_id: id, schema_version: 1, runtime: 'pi', gateway: 'magpie', supports_interrupt: true,
    approval_mode: 'none', allowed_tools: [], network: 'gateway_only', execution_timeout_ms: 120_000,
  },
  ...overrides,
})

const summary = (overrides = {}) => ({
  agent_id: 'researcher',
  agent_version_id: 'research-v2',
  label: '研究助手',
  status: 'active',
  builtin: false,
  version_no: 2,
  has_draft: false,
  responsibility: '研究职责',
  runtime: 'pi',
  revision: 4,
  updated_at: '2026-12-15T00:00:00.000Z',
  ...overrides,
})

const completeValues = () => ({
  name: '研究助手',
  responsibility: '研究职责',
  instructions: '研究指令',
  runtime: 'pi',
  modelPolicyVersionId: 'model-v1',
  timeoutSeconds: '300',
  approvalMode: 'required',
  allowedTools: ['fs.read'],
  network: 'gateway_only',
  deliverySpec: [{ key: 'result', name: 'result.md', required: true }],
})

const checklistContext = (overrides = {}) => ({
  tools,
  modelPolicies: [modelPolicy()],
  ...overrides,
})

const apiError = (code, overrides = {}) => ({
  code,
  phase: 'platform',
  message: `server message ${code}`,
  diagnostic_id: 'diag-agents',
  ...overrides,
})

test('agent labels and timeout formatting share one display vocabulary', () => {
  assert.deepEqual(agentStatusLabels, { draft: '草稿', active: '活动', disabled: '停用' })
  assert.equal(agentRuntimeLabel('pi'), 'Pi')
  assert.equal(agentRuntimeLabel('codex'), 'Codex')
  assert.equal(agentRuntimeLabel('custom'), 'custom')
  assert.equal(agentRuntimeLabel(null), '未配置')
  assert.equal(agentRuntimeLabel('   '), '未配置')
  assert.equal(approvalModeLabels.required, '需要人工审批')
  assert.equal(networkPolicyLabels.gateway_only, '仅经网关联网')
  assert.equal(agentToolLabel(tools, 'fs.read'), '读取文件')
  assert.equal(agentToolLabel(tools, 'missing.tool'), 'missing.tool')
  assert.equal(formatTimeoutSeconds(120_000), '120')
  assert.equal(formatTimeoutSeconds(1_500), '1.5')
  assert.equal(missingFieldLabels.model_policy_version_id, '模型引用')
})

test('agent list filters combine status and engine with unknown engines grouped under other', () => {
  const items = [
    summary({ agent_id: 'pi', runtime: 'pi', status: 'active', builtin: true }),
    summary({ agent_id: 'draft-codex', runtime: 'codex', status: 'draft', agent_version_id: null, version_no: null }),
    summary({ agent_id: 'disabled-pi', runtime: 'pi', status: 'disabled' }),
    summary({ agent_id: 'custom', runtime: null, status: 'active' }),
  ]
  assert.deepEqual(defaultAgentListFilter, { status: 'all', engine: 'all' })
  assert.equal(engineFilterOf('pi'), 'pi')
  assert.equal(engineFilterOf('codex'), 'codex')
  assert.equal(engineFilterOf('claude'), 'other')
  assert.equal(engineFilterOf(null), 'other')

  const ids = (filter) => filterAgentSummaries(items, filter).map(item => item.agent_id)
  assert.deepEqual(ids({ status: 'all', engine: 'all' }), ['pi', 'draft-codex', 'disabled-pi', 'custom'])
  assert.deepEqual(ids({ status: 'active', engine: 'all' }), ['pi', 'custom'])
  assert.deepEqual(ids({ status: 'draft', engine: 'all' }), ['draft-codex'])
  assert.deepEqual(ids({ status: 'disabled', engine: 'all' }), ['disabled-pi'])
  assert.deepEqual(ids({ status: 'all', engine: 'pi' }), ['pi', 'disabled-pi'])
  assert.deepEqual(ids({ status: 'all', engine: 'codex' }), ['draft-codex'])
  assert.deepEqual(ids({ status: 'all', engine: 'other' }), ['custom'])
  assert.deepEqual(ids({ status: 'active', engine: 'pi' }), ['pi'])
  assert.deepEqual(ids({ status: 'disabled', engine: 'codex' }), [])
  assert.deepEqual(agentCountByStatus(items), { draft: 1, active: 2, disabled: 1 })
})

test('agent row actions follow status, builtin and capability rules with explicit reasons', () => {
  const action = (view, kind) => view.actions.find(item => item.kind === kind)

  const active = agentRowView(summary(), builderCaps)
  assert.equal(active.statusLabel, '活动')
  assert.equal(active.versionLabel, 'v2')
  assert.equal(active.engineLabel, 'Pi')
  assert.equal(action(active, 'edit').enabled, true)
  assert.equal(action(active, 'edit').label, '编辑')
  assert.equal(action(active, 'versions').enabled, true)
  assert.equal(action(active, 'lifecycle').label, '停用')
  assert.equal(action(active, 'lifecycle').enabled, true)
  assert.equal(action(active, 'use').enabled, true)

  const draft = agentRowView(summary({
    status: 'draft', agent_version_id: null, version_no: null, has_draft: true,
  }), builderCaps)
  assert.equal(draft.statusLabel, '草稿')
  assert.equal(draft.versionLabel, '—')
  assert.equal(action(draft, 'edit').enabled, true)
  assert.equal(action(draft, 'versions').enabled, false)
  assert.match(action(draft, 'versions').reason, /草稿尚未发布/)
  assert.equal(action(draft, 'lifecycle').enabled, false)
  assert.match(action(draft, 'lifecycle').reason, /草稿尚未发布/)
  assert.equal(action(draft, 'use').enabled, false)
  assert.match(action(draft, 'use').reason, /草稿尚未发布/)
  // A draft listing label is not the same as a published version number.
  const legacyDraft = agentRowView(summary({
    status: 'draft', agent_version_id: null, version_no: null,
  }), builderCaps)
  assert.equal(action(legacyDraft, 'versions').enabled, false)
  assert.equal(action(legacyDraft, 'use').enabled, false)

  const disabled = agentRowView(summary({ status: 'disabled', version_no: 3 }), builderCaps)
  assert.equal(disabled.statusLabel, '停用')
  assert.equal(disabled.versionLabel, 'v3')
  assert.equal(action(disabled, 'lifecycle').label, '恢复')
  assert.equal(action(disabled, 'lifecycle').enabled, true)
  assert.equal(action(disabled, 'use').enabled, false)
  assert.match(action(disabled, 'use').reason, /已停用/)

  const builtin = agentRowView(summary({
    agent_id: 'pi', builtin: true, label: 'Pi', version_no: 1, runtime: 'pi',
  }), builderCaps)
  assert.equal(builtin.isBuiltin, true)
  assert.equal(action(builtin, 'edit'), undefined)
  assert.equal(action(builtin, 'clone').enabled, true)
  assert.equal(action(builtin, 'clone').label, '基于预设新建草稿')
  assert.equal(action(builtin, 'versions').enabled, true)
  assert.equal(action(builtin, 'lifecycle').enabled, false)
  assert.match(action(builtin, 'lifecycle').reason, /内置预设只读/)
  assert.equal(action(builtin, 'use').enabled, true)

  const member = agentRowView(summary(), memberCaps)
  assert.equal(action(member, 'edit').enabled, false)
  assert.equal(action(member, 'edit').reason, AGENT_PERMISSION_REASON)
  assert.equal(action(member, 'versions').enabled, true)
  assert.equal(action(member, 'lifecycle').enabled, false)
  assert.equal(action(member, 'lifecycle').reason, AGENT_PERMISSION_REASON)
  assert.equal(action(member, 'use').enabled, true)

  const memberBuiltin = agentRowView(summary({ builtin: true }), memberCaps)
  assert.equal(action(memberBuiltin, 'clone').enabled, false)
  assert.equal(action(memberBuiltin, 'clone').reason, AGENT_PERMISSION_REASON)

  const admin = agentRowView(summary(), adminCaps)
  assert.equal(action(admin, 'edit').enabled, true)
  assert.equal(action(admin, 'use').enabled, false)
  assert.equal(action(admin, 'use').reason, AGENT_WORKBENCH_REASON)

  const approver = agentRowView(summary(), approverCaps)
  assert.equal(action(approver, 'edit').enabled, false)
  assert.equal(action(approver, 'versions').enabled, false)
  assert.match(action(approver, 'versions').reason, /agents\.read/)
  assert.equal(action(approver, 'use').enabled, false)
  assert.equal(action(approver, 'use').reason, AGENT_WORKBENCH_REASON)

  assert.deepEqual(agentRowAccess(memberCaps), { canManage: false, canRead: true, canUseWorkbench: true })
  assert.deepEqual(agentRowAccess(adminCaps), { canManage: true, canRead: true, canUseWorkbench: false })
  assert.deepEqual(agentRowAccess(approverCaps), { canManage: false, canRead: false, canUseWorkbench: false })
})

test('version drawer lifecycle action mirrors list gating and read-only builtin/draft states', () => {
  const activeDetail = { status: 'active', builtin: false, current_version: fixtures.agentRelease }
  assert.deepEqual(agentLifecycleActionForDetail(activeDetail, builderCaps), {
    action: 'disable', label: '停用', enabled: true,
  })
  assert.deepEqual(agentLifecycleActionForDetail({ ...activeDetail, status: 'disabled' }, builderCaps), {
    action: 'enable', label: '恢复', enabled: true,
  })
  const builtin = agentLifecycleActionForDetail({ ...activeDetail, builtin: true }, builderCaps)
  assert.equal(builtin.enabled, false)
  assert.match(builtin.reason, /内置预设只读/)
  const draft = agentLifecycleActionForDetail({ status: 'draft', builtin: false, current_version: null }, builderCaps)
  assert.equal(draft.enabled, false)
  assert.match(draft.reason, /草稿尚未发布/)
  const member = agentLifecycleActionForDetail(activeDetail, memberCaps)
  assert.equal(member.enabled, false)
  assert.equal(member.reason, AGENT_PERMISSION_REASON)
})

test('publish checklist lists missing fields and points at the first error target', () => {
  const blank = buildPublishChecklist(defaultEditorValues(), checklistContext())
  assert.equal(blank.ready, false)
  const blankByField = Object.fromEntries(blank.errors.map(issue => [issue.field, issue]))
  for (const field of ['name', 'responsibility', 'instructions']) {
    assert.equal(blankByField[field]?.code, 'required', field)
  }
  assert.equal(blankByField.model_policy_version_id.code, 'model_policy_required')
  assert.deepEqual(firstChecklistErrorTarget(blank), { kind: 'field', field: 'name' })
  assert.equal(blank.errors[0].message, '请填写 Agent 名称。')

  const valid = buildPublishChecklist(completeValues(), checklistContext())
  assert.equal(valid.ready, true)
  assert.deepEqual(valid.errors, [])
  assert.deepEqual(valid.warnings, [])
  assert.equal(valid.issues.length, 0)

  const warned = buildPublishChecklist(completeValues(), checklistContext({ unsavedChanges: true }))
  assert.equal(warned.ready, true)
  assert.deepEqual(warned.warnings.map(issue => issue.code), ['unsaved_changes'])
  assert.equal(warned.warnings[0].target.kind, 'field')
  assert.equal(warned.warnings[0].target.field, 'form')

  const noTools = buildPublishChecklist({ ...completeValues(), allowedTools: [], approvalMode: 'none' }, checklistContext())
  assert.equal(noTools.ready, true)
  assert.deepEqual(noTools.warnings.map(issue => issue.code), ['empty_allowed_tools'])
})

test('publish checklist enforces tool, approval, timeout, model policy and delivery rules', () => {
  const codes = (result) => result.errors.map(issue => issue.code)
  const fields = (result, code) => result.errors.filter(issue => issue.code === code).map(issue => issue.field)

  const requiredNoTools = buildPublishChecklist({
    ...completeValues(), approvalMode: 'required', allowedTools: [],
  }, checklistContext())
  assert.ok(codes(requiredNoTools).includes('approval_mode_not_allowed'))
  assert.deepEqual(fields(requiredNoTools, 'approval_mode_not_allowed'), ['profile.approval_mode'])
  assert.equal(requiredNoTools.errors.find(issue => issue.code === 'approval_mode_not_allowed').target.field, 'approval-mode')

  const noneWithHighRisk = buildPublishChecklist({
    ...completeValues(), approvalMode: 'none', allowedTools: ['shell.exec'],
  }, checklistContext())
  assert.deepEqual(fields(noneWithHighRisk, 'approval_required_for_high_risk'), ['profile.approval_mode'])
  assert.equal(noneWithHighRisk.errors.find(issue => issue.code === 'approval_required_for_high_risk').target.field, 'approval-mode')

  const noneWithLowRisk = buildPublishChecklist({
    ...completeValues(), approvalMode: 'none', allowedTools: ['fs.read'],
  }, checklistContext())
  assert.equal(noneWithLowRisk.ready, true)

  const unknownTool = buildPublishChecklist({
    ...completeValues(), allowedTools: ['missing.tool'],
  }, checklistContext())
  assert.deepEqual(fields(unknownTool, 'tool_not_registered'), ['profile.allowed_tools'])
  assert.equal(unknownTool.errors.find(issue => issue.code === 'tool_not_registered').target.field, 'allowed-tools')

  const disabledTool = buildPublishChecklist({
    ...completeValues(), allowedTools: ['fs.off'],
  }, checklistContext())
  assert.deepEqual(fields(disabledTool, 'tool_disabled'), ['profile.allowed_tools'])

  const duplicateTools = buildPublishChecklist({
    ...completeValues(), allowedTools: ['fs.read', 'fs.read'],
  }, checklistContext())
  assert.deepEqual(fields(duplicateTools, 'duplicate_tool'), ['profile.allowed_tools'])

  for (const timeoutSeconds of ['', '0', '-1', '1.5', '86401', 'abc', '1e3']) {
    const badTimeout = buildPublishChecklist({ ...completeValues(), timeoutSeconds }, checklistContext())
    assert.ok(fields(badTimeout, 'invalid_execution_timeout').includes('profile.execution_timeout_ms'), timeoutSeconds)
    assert.equal(badTimeout.errors[0].target.field, 'timeout')
  }

  const tooLongName = buildPublishChecklist({ ...completeValues(), name: 'x'.repeat(129) }, checklistContext())
  assert.deepEqual(fields(tooLongName, 'too_long'), ['name'])

  const missingPolicy = buildPublishChecklist({ ...completeValues(), modelPolicyVersionId: 'model-missing' }, checklistContext())
  assert.deepEqual(fields(missingPolicy, 'model_policy_not_found'), ['model_policy_version_id'])
  const disabledPolicy = buildPublishChecklist({ ...completeValues(), modelPolicyVersionId: 'model-off' }, checklistContext({
    modelPolicies: [modelPolicy({ model_policy_version_id: 'model-off', status: 'disabled' })],
  }))
  assert.deepEqual(fields(disabledPolicy, 'model_policy_disabled'), ['model_policy_version_id'])

  const noDelivery = buildPublishChecklist({
    ...completeValues(), deliverySpec: [],
  }, checklistContext())
  assert.ok(fields(noDelivery, 'required_delivery_missing').includes('delivery_spec'))
  assert.equal(noDelivery.errors.find(issue => issue.field === 'delivery_spec').target.field, 'delivery-spec')

  const tooManyDeliveries = buildPublishChecklist({
    ...completeValues(),
    deliverySpec: Array.from({ length: 33 }, (_, index) => ({ key: `k${index}`, name: `f${index}.md`, required: true })),
  }, checklistContext())
  assert.ok(fields(tooManyDeliveries, 'invalid_delivery_spec').includes('delivery_spec'))

  const badDelivery = buildPublishChecklist({
    ...completeValues(),
    deliverySpec: [
      { key: 'Bad Key', name: 'result.md', required: false },
      { key: '', name: '', required: false },
      { key: 'result', name: 'result.md', required: false },
    ],
  }, checklistContext())
  const deliveryErrors = badDelivery.errors.filter(issue => issue.field.startsWith('delivery_spec.'))
  assert.deepEqual(deliveryErrors.map(issue => issue.field), [
    'delivery_spec.0.key', 'delivery_spec.1.key', 'delivery_spec.1.name',
  ])
  assert.equal(badDelivery.errors.find(issue => issue.code === 'invalid_delivery_spec' && issue.field === 'delivery_spec.0.key').target.kind, 'delivery-key')
  assert.equal(badDelivery.errors.find(issue => issue.field === 'delivery_spec.1.name').target.kind, 'delivery-name')
  assert.ok(fields(badDelivery, 'required_delivery_missing').includes('delivery_spec'))

  const duplicateKey = buildPublishChecklist({
    ...completeValues(),
    deliverySpec: [
      { key: 'result', name: 'a.md', required: true },
      { key: 'result', name: 'b.md', required: false },
    ],
  }, checklistContext())
  assert.deepEqual(fields(duplicateKey, 'duplicate_delivery_key'), ['delivery_spec'])

  const duplicateName = buildPublishChecklist({
    ...completeValues(),
    deliverySpec: [
      { key: 'first', name: 'result.md', required: true },
      { key: 'second', name: 'result.md', required: false },
    ],
  }, checklistContext())
  assert.deepEqual(duplicateName.warnings.map(issue => issue.code), ['duplicate_delivery_name'])
  assert.deepEqual(duplicateName.warnings[0].target, { kind: 'delivery-name', row: 0 })
})

test('draft saves allow incomplete content but block schema-invalid runtime and delivery rows', () => {
  // Empty required content is a valid incomplete draft; only shape blockers stop a save.
  assert.deepEqual(buildSaveBlockers(defaultEditorValues()), [])

  const blankRow = buildSaveBlockers({
    ...defaultEditorValues(), deliverySpec: [{ key: '', name: '', required: false }],
  })
  assert.deepEqual(blankRow, [])

  const timeout = buildSaveBlockers({ ...defaultEditorValues(), timeoutSeconds: '0' })
  assert.deepEqual(timeout.map(issue => issue.code), ['invalid_execution_timeout'])
  assert.equal(timeout[0].target.field, 'timeout')

  const rows = buildSaveBlockers({
    ...defaultEditorValues(),
    deliverySpec: [
      { key: 'only-name', name: '', required: false },
      { key: '', name: 'only-key.md', required: false },
      { key: 'has space', name: 'file.md', required: false },
    ],
  })
  assert.deepEqual(rows.map(issue => [issue.field, issue.target.kind, issue.target.row]), [
    ['delivery_spec.0.name', 'delivery-name', 0],
    ['delivery_spec.1.key', 'delivery-key', 1],
    ['delivery_spec.2.key', 'delivery-key', 2],
  ])

  const duplicateTools = buildSaveBlockers({ ...defaultEditorValues(), allowedTools: ['fs.read', 'fs.read'] })
  assert.deepEqual(duplicateTools.map(issue => issue.code), ['duplicate_tool'])
  assert.equal(duplicateTools[0].target.field, 'allowed-tools')

  const tooManyTools = buildSaveBlockers({
    ...defaultEditorValues(),
    allowedTools: Array.from({ length: 33 }, (_, index) => `tool.${index}`),
  })
  assert.deepEqual(tooManyTools.map(issue => issue.code), ['duplicate_tool'])

  const tooManyRows = buildSaveBlockers({
    ...defaultEditorValues(),
    deliverySpec: Array.from({ length: 33 }, (_, index) => ({ key: `k${index}`, name: `f${index}.md`, required: false })),
  })
  assert.ok(tooManyRows.some(issue => issue.code === 'invalid_delivery_spec' && issue.field === 'delivery_spec'))
  assert.equal(tooManyRows[0].target.field, 'delivery-spec')

  const lengths = buildSaveBlockers({
    ...defaultEditorValues(),
    name: 'n'.repeat(129),
    responsibility: 'r'.repeat(4097),
    instructions: 'i'.repeat(32769),
  })
  assert.deepEqual(lengths.map(issue => issue.field), ['name', 'responsibility', 'instructions'])
})

test('save draft payload picks draft, agent or new identity and trims nullable values', () => {
  const values = {
    ...completeValues(),
    name: '  研究助手  ',
    responsibility: '  研究职责  ',
    instructions: '  研究指令  ',
    modelPolicyVersionId: '  ',
  }
  const delivery = deliverySpecItems([
    { key: ' result ', name: ' result.md ', required: true },
    { key: ' ', name: ' ', required: false },
  ])
  assert.deepEqual(delivery, [{ key: 'result', name: 'result.md', required: true }])

  const created = buildSaveDraftInput({ revision: 0 }, values, 'prof-v1', delivery)
  assert.deepEqual(created, {
    name: '研究助手',
    responsibility: '研究职责',
    instructions: '研究指令',
    profile_version_id: 'prof-v1',
    model_policy_version_id: null,
    delivery_spec: delivery,
    expected_revision: 0,
  })
  assert.equal('draft_id' in created, false)
  assert.equal('agent_id' in created, false)

  const forPublished = buildSaveDraftInput({ agentId: 'researcher', revision: 5 }, values, '', delivery)
  assert.equal(forPublished.agent_id, 'researcher')
  assert.equal(forPublished.expected_revision, 5)
  assert.equal(forPublished.profile_version_id, null)
  assert.equal('draft_id' in forPublished, false)

  const forDraft = buildSaveDraftInput(
    { agentId: 'researcher', draftId: 'draft-1', revision: 3 }, values, 'prof-v1', delivery,
  )
  assert.equal(forDraft.draft_id, 'draft-1')
  assert.equal(forDraft.expected_revision, 3)
  assert.equal('agent_id' in forDraft, false)
})

test('editor seeds derive new, clone, draft and release editing paths from detail state', () => {
  const fresh = createEditorSeed({ kind: 'new' }, undefined)
  assert.equal(fresh.mode, 'new')
  assert.deepEqual(fresh.identity, { revision: 0 })
  assert.equal(fresh.existingRelease, null)
  assert.equal(fresh.canDiscardExistingDraft, false)
  assert.deepEqual(fresh.values, defaultEditorValues())

  const profile = profileOption('prof-v1')
  const cloned = createEditorSeed({ kind: 'clone', presetId: 'pi' }, fixtures.agentDetail, [profile])
  assert.equal(cloned.mode, 'clone')
  assert.equal(cloned.values.name, '研究助手 副本')
  assert.equal(cloned.values.runtime, 'pi')
  assert.equal(cloned.values.modelPolicyVersionId, 'model-v1')
  assert.deepEqual(cloned.identity, { revision: 0 })
  assert.equal(cloned.existingRelease, null)
  assert.equal(cloned.canDiscardExistingDraft, false)
  assert.equal(cloneAgentName(''), 'Agent 副本')

  // Edit with an existing draft resumes that draft instead of the published release.
  const draftEdit = createEditorSeed({ kind: 'edit', agentId: 'researcher' }, fixtures.agentDetail, [profile])
  assert.equal(draftEdit.mode, 'edit')
  assert.deepEqual(draftEdit.identity, { agentId: 'researcher', draftId: 'draft-1', revision: 2 })
  assert.deepEqual(draftEdit.existingRelease, fixtures.agentRelease)
  assert.equal(draftEdit.canDiscardExistingDraft, true)
  assert.equal(draftEdit.values.name, '研究助手 v3')
  assert.equal(canDiscardExistingDraft(fixtures.agentDetail), true)

  // Edit a published agent without a draft starts a fresh draft from the current release.
  const releaseDetail = { ...fixtures.agentDetail, draft: null }
  const releaseEdit = createEditorSeed({ kind: 'edit', agentId: 'researcher' }, releaseDetail, [profile])
  assert.deepEqual(releaseEdit.identity, { agentId: 'researcher', revision: 5 })
  assert.equal(releaseEdit.values.name, '研究助手')
  assert.equal(releaseEdit.values.responsibility, '研究资料并输出可验证摘要')
  assert.equal(releaseEdit.canDiscardExistingDraft, false)
  assert.equal(canDiscardExistingDraft(releaseDetail), false)

  // A draft-only agent (never published) has the default runtime and no release history.
  const draftOnly = {
    agent_id: 'fresh', label: '', status: 'draft', builtin: false, revision: 1,
    current_version: null, draft: fixtures.agentDraft, disabled_at: null,
  }
  const draftOnlySeed = createEditorSeed({ kind: 'edit', agentId: 'fresh' }, draftOnly, [profile])
  assert.deepEqual(draftOnlySeed.identity, { agentId: 'fresh', draftId: 'draft-1', revision: 2 })
  assert.equal(draftOnlySeed.existingRelease, null)
  assert.equal(draftOnlySeed.canDiscardExistingDraft, false)
  const draftOnlyDraft = { ...fixtures.agentDraft, draft_id: 'draft-2', profile_version_id: 'prof-missing' }
  const fallback = valuesFromDraft(draftOnlyDraft, [profile])
  assert.equal(fallback.runtime, 'pi')
  assert.equal(fallback.timeoutSeconds, '300')
  assert.equal(fallback.approvalMode, 'required')
  assert.deepEqual(fallback.allowedTools, ['fs.read', 'fs.write'])

  const bare = createEditorSeed({ kind: 'edit', agentId: 'bare' }, {
    agent_id: 'bare', label: '未发布助手', status: 'draft', builtin: false, revision: 2,
    current_version: null, draft: null, disabled_at: null,
  }, [])
  assert.equal(bare.values.name, '未发布助手')
  assert.deepEqual(bare.identity, { agentId: 'bare', revision: 2 })
  assert.equal(bare.existingRelease, null)

  assert.deepEqual(conflictRefreshIdentity(fixtures.agentDetail), {
    agentId: 'researcher', draftId: 'draft-1', revision: 2,
  })
  assert.deepEqual(conflictRefreshIdentity(releaseDetail), {
    agentId: 'researcher', draftId: undefined, revision: 5,
  })
})

test('editor release conversion, runtime profile matching and value equality stay deterministic', () => {
  const values = valuesFromRelease(fixtures.agentRelease)
  assert.equal(values.name, '研究助手')
  assert.equal(values.runtime, 'pi')
  assert.equal(values.modelPolicyVersionId, 'model-v1')
  assert.equal(values.timeoutSeconds, '120')
  assert.equal(values.approvalMode, 'none')
  assert.deepEqual(values.allowedTools, [])
  assert.deepEqual(values.deliverySpec, [{ key: 'result', name: 'result.md', required: true }])

  assert.equal(parseTimeoutSeconds('300'), 300)
  assert.equal(parseTimeoutSeconds(' 15 '), 15)
  assert.equal(parseTimeoutSeconds('86400'), 86_400)
  for (const bad of ['', '0', '-1', '1.5', '86401', 'abc', '1e3']) {
    assert.equal(parseTimeoutSeconds(bad), undefined, bad)
  }

  const draft = toRuntimeProfileDraft({
    ...completeValues(), allowedTools: ['fs.read', 'fs.write'], timeoutSeconds: '120',
  })
  assert.deepEqual(draft, {
    runtime: 'pi', approval_mode: 'required', allowed_tools: ['fs.read', 'fs.write'], network: 'gateway_only',
    execution_timeout_ms: 120_000,
  })
  assert.equal(toRuntimeProfileDraft({ ...completeValues(), timeoutSeconds: '0' }), undefined)

  const config = {
    ...profileOption('prof-v1').config,
    approval_mode: 'required',
    allowed_tools: ['fs.write', 'fs.read'],
    execution_timeout_ms: 120_000,
  }
  assert.equal(runtimeProfileMatches(config, draft), true)
  const reordered = { ...draft, allowed_tools: ['fs.write', 'fs.read'] }
  assert.equal(runtimeProfileMatches(config, reordered), true)
  assert.equal(runtimeProfileMatches(config, { ...draft, runtime: 'codex' }), false)
  assert.equal(runtimeProfileMatches(config, { ...draft, approval_mode: 'none' }), false)
  assert.equal(runtimeProfileMatches(config, { ...draft, execution_timeout_ms: 300_000 }), false)
  assert.equal(runtimeProfileMatches(config, { ...draft, network: 'disabled' }), false)
  assert.equal(runtimeProfileMatches(config, { ...draft, allowed_tools: ['fs.read'] }), false)

  const matching = profileOption('prof-match', { config: { ...config, profile_version_id: 'prof-match' } })
  const disabledMatch = profileOption('prof-disabled', {
    status: 'disabled', config: { ...config, profile_version_id: 'prof-disabled' },
  })
  const other = profileOption('prof-other')
  assert.equal(findMatchingRuntimeProfile([disabledMatch, other, matching], draft)?.profile_version_id, 'prof-match')
  assert.equal(findMatchingRuntimeProfile([disabledMatch, other], draft), undefined)

  const left = { ...completeValues(), allowedTools: ['fs.read'], deliverySpec: [{ key: 'result', name: 'result.md', required: true }] }
  const right = JSON.parse(JSON.stringify(left))
  assert.equal(editorValuesEqual(left, right), true)
  assert.equal(editorValuesEqual(left, { ...right, allowedTools: ['fs.write'] }), false)
  assert.equal(editorValuesEqual(left, { ...right, deliverySpec: [{ key: 'result', name: 'result.md', required: false }] }), false)
  assert.equal(editorValuesEqual(left, { ...right, name: '改名' }), false)

  assert.deepEqual(toggleToolSelection(['fs.read'], 'fs.write'), ['fs.read', 'fs.write'])
  assert.deepEqual(toggleToolSelection(['fs.read', 'fs.write'], 'fs.read'), ['fs.write'])
  assert.deepEqual(updateDeliveryRow(left.deliverySpec, 0, { required: false }), [
    { key: 'result', name: 'result.md', required: false },
  ])
  assert.deepEqual(removeDeliveryRow(left.deliverySpec, 0), [])
  const full = Array.from({ length: 32 }, (_, index) => ({ key: `k${index}`, name: `f${index}.md`, required: false }))
  assert.equal(addDeliveryRow(full).length, 32)
  assert.deepEqual(addDeliveryRow(left.deliverySpec), [
    ...left.deliverySpec, { key: '', name: '', required: false },
  ])
  assert.deepEqual(deliverySpecItems([{ key: ' k ', name: ' f.md ', required: true }]), [
    { key: 'k', name: 'f.md', required: true },
  ])
})

test('publish confirmation copy, version numbers and release summaries carry required notices', () => {
  assert.equal(nextPublishVersionNo(undefined), 1)
  assert.equal(nextPublishVersionNo({ current_version: null }), 1)
  assert.equal(nextPublishVersionNo({ current_version: fixtures.agentRelease }), 3)
  assert.equal(
    publishSuccessNotice({ ...fixtures.agentRelease, version_no: 3 }),
    '已发布 研究助手 v3。成员现在可在工作台选择该 Agent。',
  )
  const disable = disableConfirmMessage('研究助手')
  assert.match(disable, /研究助手/)
  assert.match(disable, /新任务不能再选择该 Agent/)
  assert.match(disable, /在途任务继续使用原版本/)
  assert.match(enableConfirmMessage('研究助手'), /恢复「研究助手」后，成员可在工作台重新选择该 Agent 新建任务。/)

  const editorSummary = summarizeEditorValues(completeValues(), tools, [modelPolicy()])
  const byLabel = Object.fromEntries(editorSummary.map(entry => [entry.label, entry.value]))
  assert.equal(byLabel.名称, '研究助手')
  assert.equal(byLabel.引擎, 'Pi')
  assert.equal(byLabel.模型引用, '默认模型引用 · v1')
  assert.match(byLabel.运行配置, /需要人工审批/)
  assert.match(byLabel.运行配置, /读取文件/)
  assert.match(byLabel.运行配置, /超时 300 秒/)
  assert.match(byLabel.交付清单, /result\.md（result，必交）/)

  const releaseSummary = summarizeReleaseConfig(fixtures.agentRelease)
  const releaseByLabel = Object.fromEntries(releaseSummary.map(entry => [entry.label, entry.value]))
  assert.equal(releaseByLabel.版本, 'v2')
  assert.equal(releaseByLabel.引擎, 'Pi')
  assert.equal(releaseByLabel.发布人, 'U-1')
  assert.equal(releaseByLabel.发布时间, '2026-12-15T00:00:00.000Z')
  assert.equal(releaseByLabel.配置摘要, fixtures.agentRelease.digest)
  assert.match(releaseByLabel.运行配置, /不要求审批/)
  assert.match(releaseByLabel.运行配置, /未绑定工具/)
  assert.match(releaseByLabel.模型引用, /deepseek\/deepseek-flash/)
  assert.match(releaseByLabel.交付清单, /result\.md（result，必交）/)
})

test('field error mapping targets the right form control and focuses the first invalid field', () => {
  const cases = [
    ['name', { kind: 'field', field: 'name' }],
    [' responsibility ', { kind: 'field', field: 'responsibility' }],
    ['instructions', { kind: 'field', field: 'instructions' }],
    ['profile.runtime', { kind: 'field', field: 'runtime' }],
    ['profile.execution_timeout_ms', { kind: 'field', field: 'timeout' }],
    ['profile.approval_mode', { kind: 'field', field: 'approval-mode' }],
    ['profile.network', { kind: 'field', field: 'network' }],
    ['profile.allowed_tools', { kind: 'field', field: 'allowed-tools' }],
    ['profile.allowed_tools.2', { kind: 'field', field: 'allowed-tools' }],
    ['profile_version_id', { kind: 'field', field: 'runtime' }],
    ['profile.unknown', { kind: 'field', field: 'runtime' }],
    ['model_policy_version_id', { kind: 'field', field: 'model-policy' }],
    ['model_policy.candidates.0', { kind: 'field', field: 'model-policy' }],
    ['delivery_spec', { kind: 'field', field: 'delivery-spec' }],
    ['delivery_spec.3.key', { kind: 'delivery-key', row: 3 }],
    ['delivery_spec.2.name', { kind: 'delivery-name', row: 2 }],
    ['delivery_spec.1.required', { kind: 'delivery-required', row: 1 }],
    ['delivery_spec.0', { kind: 'delivery-key', row: 0 }],
    ['unknown.field', { kind: 'field', field: 'form' }],
  ]
  for (const [field, expected] of cases) assert.deepEqual(focusTargetForField(field), expected, field)

  assert.equal(agentFieldSelector({ kind: 'field', field: 'name' }), '[data-agent-field="name"]')
  assert.equal(agentFieldSelector({ kind: 'delivery-key', row: 2 }), '[data-agent-field="delivery-key-2"]')
  assert.equal(agentFieldSelector({ kind: 'delivery-name', row: 1 }), '[data-agent-field="delivery-name-1"]')
  assert.equal(agentFieldSelector({ kind: 'delivery-required', row: 0 }), '[data-agent-field="delivery-required-0"]')

  const planned = planFieldErrors([
    { field: 'profile.execution_timeout_ms', code: 'invalid_execution_timeout' },
    { field: 'delivery_spec.1.name', code: 'invalid_delivery_spec' },
  ])
  assert.deepEqual(planned.map(item => item.target), [
    { kind: 'field', field: 'timeout' },
    { kind: 'delivery-name', row: 1 },
  ])
  assert.deepEqual(firstFieldError(planned), planned[0])
  assert.deepEqual(planFieldErrors(undefined), [])
  assert.equal(firstFieldError([]), undefined)

  const focused = []
  const root = {
    querySelector(selector) {
      if (selector === '[data-agent-field="timeout"]') return { focus() { focused.push(selector) } }
      return null
    },
  }
  assert.equal(focusAgentField(root, { kind: 'field', field: 'timeout' }), true)
  assert.deepEqual(focused, ['[data-agent-field="timeout"]'])
  assert.equal(focusAgentField(root, { kind: 'field', field: 'name' }), false)
  assert.equal(focusAgentField(null, { kind: 'field', field: 'timeout' }), false)
})

test('agent command errors classify conflicts, permission, validation and readonly outcomes', () => {
  const fallback = describeAgentError(new Error('network down'))
  assert.equal(fallback.kind, 'unknown')
  assert.equal(fallback.message, '操作失败，请稍后重试。')
  assert.equal(fallback.refreshRecommended, false)

  const revision = describeAgentError(apiError('REVISION_CONFLICT'))
  assert.equal(revision.kind, 'revision')
  assert.equal(revision.refreshRecommended, true)
  assert.equal(revision.diagnosticId, 'diag-agents')
  assert.match(revision.message, /当前输入会保留/)

  const draftConflict = describeAgentError(apiError('AGENT_DRAFT_CONFLICT'))
  assert.equal(draftConflict.kind, 'revision')
  assert.equal(draftConflict.refreshRecommended, true)

  for (const code of ['ROLE_FORBIDDEN', 'ACCESS_DENIED', 'CAPABILITY_REQUIRED']) {
    const denied = describeAgentError(apiError(code))
    assert.equal(denied.kind, 'forbidden', code)
    assert.match(denied.message, /无权管理 Agent/)
  }

  const validation = describeAgentError(apiError('INVALID_AGENT_RELEASE', {
    field_errors: [
      { field: 'name', code: 'required' },
      { field: 'profile.execution_timeout_ms', code: 'invalid_execution_timeout' },
      { field: 'delivery_spec.0.name', code: 'invalid_delivery_spec' },
    ],
  }))
  assert.equal(validation.kind, 'validation')
  assert.equal(validation.message, '发布校验未通过，请修正标出的字段后重试。')
  assert.deepEqual(validation.fieldIssues.map(issue => issue.message), [
    '请填写 Agent 名称。', '执行超时必须为正整数秒。', '交付清单格式无效，请检查每项 key 和文件名。',
  ])
  assert.deepEqual(validation.fieldIssues.map(issue => issue.target), [
    { kind: 'field', field: 'name' },
    { kind: 'field', field: 'timeout' },
    { kind: 'delivery-name', row: 0 },
  ])
  assert.deepEqual(validation.firstTarget, { kind: 'field', field: 'name' })
  assert.equal(describeAgentError(apiError('INVALID_AGENT_RELEASE')).kind, 'validation')
  assert.match(describeAgentError(apiError('INVALID_AGENT_RELEASE')).message, /server message INVALID_AGENT_RELEASE/)

  const expectedKinds = {
    AGENT_READONLY: 'readonly',
    AGENT_NOT_PUBLISHED: 'not-published',
    AGENT_DISABLED: 'disabled',
    AGENT_RELEASE_CONFLICT: 'conflict',
    KEY_CONFLICT: 'conflict',
    RESOURCE_NOT_FOUND: 'not-found',
    MALFORMED_REQUEST: 'validation',
    SOME_FUTURE_CODE: 'unknown',
  }
  for (const [code, kind] of Object.entries(expectedKinds)) {
    const presented = describeAgentError(apiError(code))
    assert.equal(presented.kind, kind, code)
    assert.equal(presented.refreshRecommended, false, code)
    assert.equal(presented.diagnosticId, 'diag-agents', code)
  }

  assert.equal(serverFieldMessage('name', 'required'), '请填写 Agent 名称。')
  assert.equal(serverFieldMessage('responsibility', 'required'), '请填写职责摘要。')
  assert.equal(serverFieldMessage('instructions', 'required'), '请填写系统指令。')
  assert.equal(serverFieldMessage('name', 'tool_disabled'), '所选工具已停用，请取消绑定。')
  assert.equal(serverFieldMessage('name', 'future_code'), '该字段校验未通过，请检查后重试。')

  assert.deepEqual(describeAgentFieldErrors([
    { field: 'profile.approval_mode', code: 'approval_mode_not_allowed' },
  ]), [{
    field: 'profile.approval_mode',
    code: 'approval_mode_not_allowed',
    target: { kind: 'field', field: 'approval-mode' },
    message: '审批模式为“需要人工审批”时至少绑定一个允许工具。',
  }])

  assert.deepEqual(describeAgentCommandFailure({ message: '请求未发送' }), {
    rejected: '请求未发送', uncertain: '请求未发送',
  })
  const rejected = describeAgentCommandFailure({
    message: '请求失败', error: apiError('REVISION_CONFLICT'), uncertain: false,
  })
  assert.match(rejected.rejected, /配置已被其他操作更新/)
  assert.match(rejected.uncertain, /配置已被其他操作更新/)
  const uncertain = describeAgentCommandFailure({
    message: '连接中断，结果待核对', error: apiError('SOME_FUTURE_CODE'), uncertain: true,
  })
  assert.match(uncertain.rejected, /server message SOME_FUTURE_CODE/)
  assert.equal(uncertain.uncertain, '连接中断，结果待核对')
})
