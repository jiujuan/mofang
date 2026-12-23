// Agent editor domain model: seed conversion from drafts/releases, form mutation helpers, runtime profile
// matching, draft payload building and the live publish checklist shared with unit tests.
import type {
  AgentDeliverySpecItem, AgentDetail, AgentDraft, AgentRelease, CatalogModelPolicyOption, CatalogProfileOption,
  RuntimeProfileDraft, SaveAgentDraftInput, ToolSummary,
} from '@mofang/contracts/public'
import type { AgentFieldTarget } from './agent-field-target.js'
import {
  agentRuntimeLabel, agentToolLabel, approvalModeLabels, formatTimeoutSeconds, networkPolicyLabels,
} from './agent-labels.js'

export type AgentRuntime = 'pi' | 'codex'
export type AgentApprovalMode = 'none' | 'required'

export interface DeliveryRowValue {
  readonly key: string
  readonly name: string
  readonly required: boolean
}

export interface AgentEditorValues {
  readonly name: string
  readonly responsibility: string
  readonly instructions: string
  readonly runtime: AgentRuntime
  readonly modelPolicyVersionId: string
  readonly timeoutSeconds: string
  readonly approvalMode: AgentApprovalMode
  readonly allowedTools: readonly string[]
  readonly network: 'gateway_only'
  readonly deliverySpec: readonly DeliveryRowValue[]
}

export interface AgentDraftIdentity {
  readonly agentId?: string | undefined
  readonly draftId?: string | undefined
  readonly revision: number
}

export type AgentEditorTarget =
  | { readonly kind: 'new' }
  | { readonly kind: 'clone'; readonly presetId: string }
  | { readonly kind: 'edit'; readonly agentId: string }

export interface AgentEditorSeed {
  readonly mode: 'new' | 'clone' | 'edit'
  readonly values: AgentEditorValues
  readonly identity: AgentDraftIdentity
  readonly existingRelease: AgentRelease | null
  readonly canDiscardExistingDraft: boolean
}

export const MAX_EXECUTION_TIMEOUT_SECONDS = 86_400
export const DEFAULT_TIMEOUT_SECONDS = '300'
export const DEFAULT_TOOLS = ['fs.read', 'fs.write'] as const

export const deliveryKeyPattern = /^[a-z][a-z0-9_-]{0,31}$/
export const deliveryNamePattern = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

export function defaultEditorValues(): AgentEditorValues {
  return {
    name: '',
    responsibility: '',
    instructions: '',
    runtime: 'pi',
    modelPolicyVersionId: '',
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    approvalMode: 'required',
    allowedTools: [...DEFAULT_TOOLS],
    network: 'gateway_only',
    deliverySpec: [{ key: 'result', name: 'result.md', required: true }],
  }
}

export function cloneEditorValues(values: AgentEditorValues): AgentEditorValues {
  return {
    ...values,
    allowedTools: [...values.allowedTools],
    deliverySpec: values.deliverySpec.map(row => ({ ...row })),
  }
}

function valuesFromProfileConfig(
  config: {
    readonly runtime: string
    readonly approval_mode: AgentApprovalMode
    readonly allowed_tools: readonly string[]
    readonly execution_timeout_ms: number
  },
): Pick<AgentEditorValues, 'runtime' | 'approvalMode' | 'allowedTools' | 'timeoutSeconds' | 'network'> {
  return {
    runtime: config.runtime === 'codex' ? 'codex' : 'pi',
    approvalMode: config.approval_mode,
    allowedTools: [...config.allowed_tools],
    timeoutSeconds: formatTimeoutSeconds(config.execution_timeout_ms),
    network: 'gateway_only',
  }
}

export function defaultProfileConfig(): Pick<
  AgentEditorValues, 'runtime' | 'approvalMode' | 'allowedTools' | 'timeoutSeconds' | 'network'
> {
  return valuesFromProfileConfig({
    runtime: 'pi',
    approval_mode: 'required',
    allowed_tools: DEFAULT_TOOLS,
    execution_timeout_ms: Number(DEFAULT_TIMEOUT_SECONDS) * 1000,
  })
}

export function valuesFromRelease(release: AgentRelease): AgentEditorValues {
  return {
    name: release.label,
    responsibility: release.responsibility,
    instructions: release.instructions,
    ...valuesFromProfileConfig({
      runtime: release.profile.runtime,
      approval_mode: release.profile.approval_mode,
      allowed_tools: release.profile.allowed_tools,
      execution_timeout_ms: release.profile.execution_timeout_ms,
    }),
    modelPolicyVersionId: release.model_policy.model_policy_version_id,
    deliverySpec: release.delivery_spec.map(item => ({ key: item.key, name: item.name, required: item.required })),
  }
}

export function valuesFromDraft(
  draft: AgentDraft,
  profiles: readonly CatalogProfileOption[] = [],
): AgentEditorValues {
  const profile = draft.profile_version_id === null
    ? undefined
    : profiles.find(option => option.profile_version_id === draft.profile_version_id)
  const runtimeFields = profile
    ? valuesFromProfileConfig(profile.config)
    : defaultProfileConfig()
  return {
    name: draft.name,
    responsibility: draft.responsibility,
    instructions: draft.instructions,
    ...runtimeFields,
    modelPolicyVersionId: draft.model_policy_version_id ?? '',
    deliverySpec: draft.delivery_spec.map(item => ({ key: item.key, name: item.name, required: item.required })),
  }
}

export function resolveEditorTargetLabel(target: AgentEditorTarget, release: AgentRelease | null): string | undefined {
  if (target.kind === 'new') return undefined
  const label = release?.label
  if (target.kind === 'clone') return label ? `基于内置预设「${label}」` : '基于内置预设'
  return label ? `Agent：${label}` : undefined
}

export function cloneAgentName(label: string): string {
  const base = label.trim() || 'Agent'
  return (base + ' 副本').slice(0, 128)
}

export function createEditorSeed(
  target: AgentEditorTarget,
  detail: AgentDetail | undefined,
  profiles: readonly CatalogProfileOption[] = [],
): AgentEditorSeed {
  if (target.kind === 'new') {
    const values = defaultEditorValues()
    return {
      mode: 'new', values, identity: { revision: 0 }, existingRelease: null, canDiscardExistingDraft: false,
    }
  }
  if (target.kind === 'clone') {
    const release = detail?.current_version
    if (!release) throw new Error('Clone preset release is missing')
    const values = { ...valuesFromRelease(release), name: cloneAgentName(release.label) }
    return {
      mode: 'clone', values, identity: { revision: 0 }, existingRelease: null, canDiscardExistingDraft: false,
    }
  }
  if (!detail) throw new Error('Edit target detail is missing')
  if (detail.draft) {
    return {
      mode: 'edit',
      values: valuesFromDraft(detail.draft, profiles),
      identity: {
        agentId: detail.agent_id, draftId: detail.draft.draft_id, revision: detail.draft.revision,
      },
      existingRelease: detail.current_version,
      canDiscardExistingDraft: detail.current_version !== null,
    }
  }
  if (detail.current_version) {
    return {
      mode: 'edit',
      values: valuesFromRelease(detail.current_version),
      identity: { agentId: detail.agent_id, revision: detail.revision },
      existingRelease: detail.current_version,
      canDiscardExistingDraft: false,
    }
  }
  return {
    mode: 'edit',
    values: { ...defaultEditorValues(), name: detail.label },
    identity: { agentId: detail.agent_id, revision: detail.revision },
    existingRelease: null,
    canDiscardExistingDraft: false,
  }
}

export function canDiscardExistingDraft(detail: AgentDetail | undefined): boolean {
  return !!detail && detail.draft !== null && detail.current_version !== null
}

export function conflictRefreshIdentity(detail: AgentDetail): AgentDraftIdentity {
  if (detail.draft) {
    return { agentId: detail.agent_id, draftId: detail.draft.draft_id, revision: detail.draft.revision }
  }
  return { agentId: detail.agent_id, draftId: undefined, revision: detail.revision }
}

export function editorValuesEqual(left: AgentEditorValues, right: AgentEditorValues): boolean {
  if (left.name !== right.name || left.responsibility !== right.responsibility ||
      left.instructions !== right.instructions || left.runtime !== right.runtime ||
      left.modelPolicyVersionId !== right.modelPolicyVersionId || left.timeoutSeconds !== right.timeoutSeconds ||
      left.approvalMode !== right.approvalMode || left.network !== right.network ||
      left.allowedTools.length !== right.allowedTools.length ||
      left.deliverySpec.length !== right.deliverySpec.length) return false
  if (left.allowedTools.some((tool, index) => tool !== right.allowedTools[index])) return false
  return left.deliverySpec.every((row, index) => {
    const other = right.deliverySpec[index]
    return other !== undefined && row.key === other.key && row.name === other.name && row.required === other.required
  })
}

export function toggleToolSelection(tools: readonly string[], toolId: string): string[] {
  return tools.includes(toolId) ? tools.filter(id => id !== toolId) : [...tools, toolId]
}

export function addDeliveryRow(rows: readonly DeliveryRowValue[]): DeliveryRowValue[] {
  if (rows.length >= 32) return [...rows]
  return [...rows, { key: '', name: '', required: false }]
}

export function updateDeliveryRow(
  rows: readonly DeliveryRowValue[],
  index: number,
  patch: Partial<DeliveryRowValue>,
): DeliveryRowValue[] {
  return rows.map((row, current) => current === index ? { ...row, ...patch } : row)
}

export function removeDeliveryRow(rows: readonly DeliveryRowValue[], index: number): DeliveryRowValue[] {
  return rows.filter((_, current) => current !== index)
}

export function trimmedDeliveryRows(rows: readonly DeliveryRowValue[]): DeliveryRowValue[] {
  return rows.map(row => ({ key: row.key.trim(), name: row.name.trim(), required: row.required }))
}

// Blank placeholder rows are omitted so drafts and releases never carry schema-invalid empty delivery items.
export function deliverySpecItems(rows: readonly DeliveryRowValue[]): AgentDeliverySpecItem[] {
  return trimmedDeliveryRows(rows)
    .filter(row => row.key !== '' || row.name !== '')
    .map(row => ({ key: row.key, name: row.name, required: row.required }))
}

export function parseTimeoutSeconds(value: string): number | undefined {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const seconds = Number(trimmed)
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > MAX_EXECUTION_TIMEOUT_SECONDS) return undefined
  return seconds
}

export function toRuntimeProfileDraft(values: AgentEditorValues): RuntimeProfileDraft | undefined {
  const seconds = parseTimeoutSeconds(values.timeoutSeconds)
  if (seconds === undefined) return undefined
  return {
    runtime: values.runtime,
    approval_mode: values.approvalMode,
    allowed_tools: [...values.allowedTools],
    network: values.network,
    execution_timeout_ms: seconds * 1000,
  }
}

function sameAllowedTools(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const sortedLeft = [...left].sort()
  const sortedRight = [...right].sort()
  return sortedLeft.every((tool, index) => tool === sortedRight[index])
}

export function runtimeProfileMatches(
  config: Pick<CatalogProfileOption['config'], 'runtime' | 'approval_mode' | 'allowed_tools' | 'network' | 'execution_timeout_ms'>,
  draft: RuntimeProfileDraft,
): boolean {
  return config.runtime === draft.runtime && config.approval_mode === draft.approval_mode &&
    config.network === draft.network && config.execution_timeout_ms === draft.execution_timeout_ms &&
    sameAllowedTools(config.allowed_tools, draft.allowed_tools)
}

// Only enabled profile versions can be reused by publication; disabled matches fall through to a new custom version.
export function findMatchingRuntimeProfile(
  profiles: readonly CatalogProfileOption[],
  draft: RuntimeProfileDraft,
): CatalogProfileOption | undefined {
  return profiles.find(profile => profile.status === 'enabled' && runtimeProfileMatches(profile.config, draft))
}

export type AgentChecklistSeverity = 'error' | 'warning'

export interface AgentChecklistIssue {
  readonly severity: AgentChecklistSeverity
  readonly field: string
  readonly code: string
  readonly message: string
  readonly target: AgentFieldTarget
}

export interface AgentChecklistResult {
  readonly issues: readonly AgentChecklistIssue[]
  readonly errors: readonly AgentChecklistIssue[]
  readonly warnings: readonly AgentChecklistIssue[]
  readonly ready: boolean
}

function issue(
  severity: AgentChecklistSeverity,
  field: string,
  code: string,
  message: string,
  target: AgentFieldTarget,
): AgentChecklistIssue {
  return { severity, field, code, message, target }
}

function fieldError(field: string, code: string, message: string, target: AgentFieldTarget): AgentChecklistIssue {
  return issue('error', field, code, message, target)
}

function warning(field: string, code: string, message: string, target: AgentFieldTarget): AgentChecklistIssue {
  return issue('warning', field, code, message, target)
}

// Draft saving accepts incomplete required fields but the transport schema still requires valid runtime and
// delivery row shapes, so only those schema-level blockers stop a save.
export function buildSaveBlockers(values: AgentEditorValues): AgentChecklistIssue[] {
  const blockers: AgentChecklistIssue[] = []
  const name = values.name.trim()
  const responsibility = values.responsibility.trim()
  const instructions = values.instructions.trim()
  if (name.length > 128) {
    blockers.push(fieldError('name', 'too_long', '名称最多 128 个字符。', { kind: 'field', field: 'name' }))
  }
  if (responsibility.length > 4096) {
    blockers.push(fieldError('responsibility', 'too_long', '职责摘要最多 4096 个字符。', {
      kind: 'field', field: 'responsibility',
    }))
  }
  if (instructions.length > 32768) {
    blockers.push(fieldError('instructions', 'too_long', '系统指令最多 32768 个字符。', {
      kind: 'field', field: 'instructions',
    }))
  }
  if (parseTimeoutSeconds(values.timeoutSeconds) === undefined) {
    blockers.push(fieldError('profile.execution_timeout_ms', 'invalid_execution_timeout',
      '执行超时必须为 1–86400 的整数秒。', { kind: 'field', field: 'timeout' }))
  }
  if (new Set(values.allowedTools).size !== values.allowedTools.length || values.allowedTools.length > 32) {
    blockers.push(fieldError('profile.allowed_tools', 'duplicate_tool', '允许工具不能重复且最多 32 个。', {
      kind: 'field', field: 'allowed-tools',
    }))
  }
  if (values.deliverySpec.length > 32) {
    blockers.push(fieldError('delivery_spec', 'invalid_delivery_spec', '交付清单最多 32 项。', {
      kind: 'field', field: 'delivery-spec',
    }))
  }
  values.deliverySpec.forEach((row, index) => {
    const key = row.key.trim()
    const nameValue = row.name.trim()
    if (key === '' && nameValue === '') return
    if (key === '' || /\s/.test(key)) {
      blockers.push(fieldError(`delivery_spec.${index}.key`, 'invalid_delivery_spec',
        '请填写交付项 key，且不能包含空白字符。', { kind: 'delivery-key', row: index }))
    }
    if (nameValue === '') {
      blockers.push(fieldError(`delivery_spec.${index}.name`, 'invalid_delivery_spec',
        '请填写交付项文件名，或移除该行。', { kind: 'delivery-name', row: index }))
    }
  })
  return blockers
}

export interface PublishChecklistContext {
  readonly tools: readonly ToolSummary[]
  readonly modelPolicies: readonly CatalogModelPolicyOption[]
  readonly unsavedChanges?: boolean | undefined
}

export function buildPublishChecklist(
  values: AgentEditorValues,
  context: PublishChecklistContext,
): AgentChecklistResult {
  const errors: AgentChecklistIssue[] = []
  const warnings: AgentChecklistIssue[] = []
  const name = values.name.trim()
  const responsibility = values.responsibility.trim()
  const instructions = values.instructions.trim()
  const nameTarget: AgentFieldTarget = { kind: 'field', field: 'name' }
  const responsibilityTarget: AgentFieldTarget = { kind: 'field', field: 'responsibility' }
  const instructionsTarget: AgentFieldTarget = { kind: 'field', field: 'instructions' }

  if (name === '') errors.push(fieldError('name', 'required', '请填写 Agent 名称。', nameTarget))
  else if (name.length > 128) errors.push(fieldError('name', 'too_long', '名称最多 128 个字符。', nameTarget))
  if (responsibility === '') {
    errors.push(fieldError('responsibility', 'required', '请填写职责摘要。', responsibilityTarget))
  } else if (responsibility.length > 4096) {
    errors.push(fieldError('responsibility', 'too_long', '职责摘要最多 4096 个字符。', responsibilityTarget))
  }
  if (instructions === '') {
    errors.push(fieldError('instructions', 'required', '请填写系统指令。', instructionsTarget))
  } else if (instructions.length > 32768) {
    errors.push(fieldError('instructions', 'too_long', '系统指令最多 32768 个字符。', instructionsTarget))
  }

  const timeoutTarget: AgentFieldTarget = { kind: 'field', field: 'timeout' }
  if (parseTimeoutSeconds(values.timeoutSeconds) === undefined) {
    errors.push(fieldError('profile.execution_timeout_ms', 'invalid_execution_timeout',
      '执行超时必须为 1–86400 的整数秒。', timeoutTarget))
  }

  const toolsTarget: AgentFieldTarget = { kind: 'field', field: 'allowed-tools' }
  const toolMap = new Map(context.tools.map(tool => [tool.tool_id, tool]))
  if (new Set(values.allowedTools).size !== values.allowedTools.length || values.allowedTools.length > 32) {
    errors.push(fieldError('profile.allowed_tools', 'duplicate_tool', '允许工具不能重复且最多 32 个。', toolsTarget))
  }
  const selectedTools: ToolSummary[] = []
  for (const toolId of values.allowedTools) {
    const tool = toolMap.get(toolId)
    if (!tool) {
      errors.push(fieldError('profile.allowed_tools', 'tool_not_registered',
        `工具 ${toolId} 未登记，请取消绑定或刷新工具目录。`, toolsTarget))
      continue
    }
    selectedTools.push(tool)
    if (tool.status !== 'enabled') {
      errors.push(fieldError('profile.allowed_tools', 'tool_disabled',
        `工具「${tool.name}」已停用，请取消绑定。`, toolsTarget))
    }
  }
  const approvalTarget: AgentFieldTarget = { kind: 'field', field: 'approval-mode' }
  if (values.approvalMode === 'required' && values.allowedTools.length === 0) {
    errors.push(fieldError('profile.approval_mode', 'approval_mode_not_allowed',
      '审批模式为“需要人工审批”时至少绑定一个允许工具。', approvalTarget))
  }
  if (values.approvalMode === 'none' && selectedTools.some(tool => tool.risk_level === 'high')) {
    errors.push(fieldError('profile.approval_mode', 'approval_required_for_high_risk',
      '包含高风险工具时审批模式必须为“需要人工审批”。', approvalTarget))
  }
  if (values.allowedTools.length === 0) {
    warnings.push(warning('profile.allowed_tools', 'empty_allowed_tools',
      '未绑定允许工具，发布后 Agent 无法调用工具。', toolsTarget))
  }

  const modelTarget: AgentFieldTarget = { kind: 'field', field: 'model-policy' }
  const policyId = values.modelPolicyVersionId.trim()
  if (policyId === '') {
    errors.push(fieldError('model_policy_version_id', 'model_policy_required', '请选择模型引用。', modelTarget))
  } else {
    const policy = context.modelPolicies.find(option => option.model_policy_version_id === policyId)
    if (!policy) {
      errors.push(fieldError('model_policy_version_id', 'model_policy_not_found',
        '所选模型引用不存在，请重新选择。', modelTarget))
    } else if (policy.status !== 'enabled') {
      errors.push(fieldError('model_policy_version_id', 'model_policy_disabled',
        '所选模型引用已停用，请重新选择。', modelTarget))
    }
  }

  const deliveryTarget: AgentFieldTarget = { kind: 'field', field: 'delivery-spec' }
  if (values.deliverySpec.length === 0) {
    errors.push(fieldError('delivery_spec', 'required_delivery_missing', '交付清单至少需要一项。', deliveryTarget))
  } else if (values.deliverySpec.length > 32) {
    errors.push(fieldError('delivery_spec', 'invalid_delivery_spec', '交付清单最多 32 项。', deliveryTarget))
  }
  const keyIndexes = new Map<string, number[]>()
  const nameIndexes = new Map<string, number[]>()
  values.deliverySpec.forEach((row, index) => {
    const key = row.key.trim()
    const rowName = row.name.trim()
    if (key === '') {
      errors.push(fieldError(`delivery_spec.${index}.key`, 'invalid_delivery_spec',
        '请填写交付项 key。', { kind: 'delivery-key', row: index }))
    } else if (!deliveryKeyPattern.test(key)) {
      errors.push(fieldError(`delivery_spec.${index}.key`, 'invalid_delivery_spec',
        'key 需以小写字母开头，仅含小写字母、数字、下划线或连字符，最长 32 个字符。',
        { kind: 'delivery-key', row: index }))
    } else {
      keyIndexes.set(key, [...(keyIndexes.get(key) ?? []), index])
    }
    if (rowName === '') {
      errors.push(fieldError(`delivery_spec.${index}.name`, 'invalid_delivery_spec',
        '请填写交付项文件名。', { kind: 'delivery-name', row: index }))
    } else if (rowName.length > 128 || !deliveryNamePattern.test(rowName)) {
      errors.push(fieldError(`delivery_spec.${index}.name`, 'invalid_delivery_spec',
        '文件名需以字母或数字开头，仅含字母、数字、点、下划线或连字符，最长 128 个字符。',
        { kind: 'delivery-name', row: index }))
    } else {
      nameIndexes.set(rowName, [...(nameIndexes.get(rowName) ?? []), index])
    }
  })
  for (const [key, indexes] of keyIndexes) {
    if (indexes.length > 1) {
      errors.push(fieldError('delivery_spec', 'duplicate_delivery_key',
        `交付项 key 重复：${key}。`, deliveryTarget))
    }
  }
  if (values.deliverySpec.length > 0 && !values.deliverySpec.some(row => row.required)) {
    errors.push(fieldError('delivery_spec', 'required_delivery_missing',
      '至少需要一项必交交付物。', deliveryTarget))
  }
  for (const [rowName, indexes] of nameIndexes) {
    if (indexes.length > 1) {
      warnings.push(warning('delivery_spec', 'duplicate_delivery_name',
        `交付文件名重复：${rowName}，请确认是否需要区分。`, { kind: 'delivery-name', row: indexes[0] ?? 0 }))
    }
  }
  if (context.unsavedChanges) {
    warnings.push(warning('form', 'unsaved_changes',
      '存在未保存修改，发布会先保存当前草稿内容。', { kind: 'field', field: 'form' }))
  }

  const issues = [...errors, ...warnings]
  return { issues, errors, warnings, ready: errors.length === 0 }
}

export function firstChecklistErrorTarget(checklist: AgentChecklistResult): AgentFieldTarget | undefined {
  return checklist.errors[0]?.target
}

export function buildSaveDraftInput(
  identity: AgentDraftIdentity,
  values: AgentEditorValues,
  profileVersionId: string,
  deliverySpec: readonly AgentDeliverySpecItem[],
): SaveAgentDraftInput {
  const common = {
    name: values.name.trim(),
    responsibility: values.responsibility.trim(),
    instructions: values.instructions.trim(),
    profile_version_id: profileVersionId || null,
    model_policy_version_id: values.modelPolicyVersionId.trim() || null,
    delivery_spec: deliverySpec.map(item => ({ key: item.key, name: item.name, required: item.required })),
  }
  if (identity.draftId !== undefined) {
    return { draft_id: identity.draftId, ...common, expected_revision: identity.revision }
  }
  if (identity.agentId !== undefined) {
    return { agent_id: identity.agentId, ...common, expected_revision: identity.revision }
  }
  return { ...common, expected_revision: 0 }
}

export function nextPublishVersionNo(detail: AgentDetail | undefined): number {
  return (detail?.current_version?.version_no ?? 0) + 1
}

export function publishSuccessNotice(release: AgentRelease): string {
  return `已发布 ${release.label} v${release.version_no}。成员现在可在工作台选择该 Agent。`
}

export function disableConfirmMessage(label: string): string {
  return `停用「${label}」后，新任务不能再选择该 Agent，在途任务继续使用原版本。`
}

export function enableConfirmMessage(label: string): string {
  return `恢复「${label}」后，成员可在工作台重新选择该 Agent 新建任务。`
}

export function modelPolicyOptionLabel(option: CatalogModelPolicyOption): string {
  return `${option.label} · v${option.version_no}${option.status === 'disabled' ? '（已停用）' : ''}`
}

export function profileOptionLabel(option: CatalogProfileOption): string {
  return `${option.label} · v${option.version_no}${option.status === 'disabled' ? '（已停用）' : ''}`
}

export interface AgentSummaryEntry {
  readonly label: string
  readonly value: string
}

function deliverySummary(items: readonly AgentDeliverySpecItem[]): string {
  if (items.length === 0) return '未配置'
  return items.map(item => `${item.name}（${item.key}${item.required ? '，必交' : '，可选'}）`).join('、')
}

export function summarizeEditorValues(
  values: AgentEditorValues,
  tools: readonly ToolSummary[],
  modelPolicies: readonly CatalogModelPolicyOption[],
): AgentSummaryEntry[] {
  const policy = modelPolicies.find(option => option.model_policy_version_id === values.modelPolicyVersionId.trim())
  const selectedTools = values.allowedTools.length === 0
    ? '未绑定工具'
    : values.allowedTools.map(toolId => agentToolLabel(tools, toolId)).join('、')
  const delivery = deliverySpecItems(values.deliverySpec)
  return [
    { label: '名称', value: values.name.trim() || '未填写' },
    { label: '职责摘要', value: values.responsibility.trim() || '未填写' },
    { label: '引擎', value: agentRuntimeLabel(values.runtime) },
    {
      label: '运行配置',
      value: `${approvalModeLabels[values.approvalMode]} · ${selectedTools} · 超时 ${values.timeoutSeconds || '—'} 秒 · ${networkPolicyLabels.gateway_only}`,
    },
    {
      label: '模型引用',
      value: policy ? modelPolicyOptionLabel(policy) : values.modelPolicyVersionId.trim() || '未选择',
    },
    { label: '交付清单', value: delivery.length === 0 ? '未配置' : deliverySummary(delivery) },
  ]
}

export function summarizeReleaseLine(release: AgentRelease): string {
  const requiredCount = release.delivery_spec.filter(item => item.required).length
  const tools = release.profile.allowed_tools.length === 0
    ? '无工具'
    : release.profile.allowed_tools.join('、')
  return `${agentRuntimeLabel(release.runtime)} · ${approvalModeLabels[release.profile.approval_mode]} · ${tools} · 超时 ${formatTimeoutSeconds(release.profile.execution_timeout_ms)} 秒 · 模型候选 ${release.model_policy.candidates.length} 个 · 必交 ${requiredCount} 项`
}

export function summarizeReleaseConfig(release: AgentRelease): AgentSummaryEntry[] {
  return [
    { label: '名称', value: release.label },
    { label: '版本', value: `v${release.version_no}` },
    { label: '引擎', value: agentRuntimeLabel(release.runtime) },
    { label: '职责摘要', value: release.responsibility || '未填写' },
    {
      label: '运行配置',
      value: `${approvalModeLabels[release.profile.approval_mode]} · ${
        release.profile.allowed_tools.length === 0
          ? '未绑定工具'
          : release.profile.allowed_tools.join('、')
      } · 超时 ${formatTimeoutSeconds(release.profile.execution_timeout_ms)} 秒 · ${
        networkPolicyLabels[release.profile.network === 'gateway_only' ? 'gateway_only' : 'disabled']
      }`,
    },
    {
      label: '模型引用',
      value: `${release.model_policy.model_policy_version_id}（${release.model_policy.candidates.map(item => item.selection.route).join('、')}）`,
    },
    {
      label: '交付清单',
      value: deliverySummary(release.delivery_spec.map(item => ({
        key: item.key, name: item.name, required: item.required,
      }))),
    },
    { label: '系统指令', value: release.instructions || '未填写' },
    { label: '发布人', value: release.published_by },
    { label: '发布时间', value: release.published_at },
    { label: '配置摘要', value: release.digest },
  ]
}
