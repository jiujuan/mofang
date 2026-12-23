// Agent command error vocabulary: classifies platform failures into conflict, permission, validation and
// transport states and maps field-level release errors to focusable form targets.
import type { ApiError } from '@mofang/contracts/public'
import { formatApiError, parseApiError, type CommandFailure } from '../../../lib/command-error.js'
import {
  focusTargetForField, planFieldErrors, type AgentFieldTarget, type PlannedFieldError,
} from './agent-field-target.js'

export type AgentErrorKind =
  | 'revision'
  | 'forbidden'
  | 'validation'
  | 'readonly'
  | 'not-published'
  | 'disabled'
  | 'not-found'
  | 'conflict'
  | 'omitted'
  | 'unknown'

export interface AgentFieldIssue extends PlannedFieldError {
  readonly message: string
}

export interface AgentErrorPresentation {
  readonly kind: AgentErrorKind
  readonly message: string
  readonly fieldIssues: readonly AgentFieldIssue[]
  readonly firstTarget?: AgentFieldTarget | undefined
  readonly refreshRecommended: boolean
  readonly diagnosticId?: string | undefined
}

const fieldCodeMessages: Readonly<Record<string, string>> = {
  required: '该字段不能为空。',
  invalid_profile: '运行配置无效，请检查引擎、审批模式、工具和超时。',
  profile_required: '请选择运行配置。',
  profile_not_found: '所选运行配置版本不存在，请重新选择。',
  profile_kind_mismatch: '运行配置引用类型不匹配，请重新选择。',
  profile_disabled: '所选运行配置版本已停用，请调整配置或重新选择。',
  invalid_profile_json: '运行配置内容无效，请调整后重试。',
  unsupported_runtime: '运行引擎不受支持，请选择 Pi 或 Codex。',
  supports_interrupt_required: '运行配置需要支持中断。',
  gateway_only_required: '网络策略必须为仅经网关联网。',
  invalid_execution_timeout: '执行超时必须为正整数秒。',
  execution_timeout_out_of_range: '执行超时不能超过 86400 秒。',
  invalid_allowed_tools: '允许工具列表无效。',
  invalid_tool_id: '允许工具标识无效。',
  duplicate_tool: '允许工具不能重复。',
  tool_not_registered: '所选工具未登记，请取消绑定或刷新工具目录。',
  tool_disabled: '所选工具已停用，请取消绑定。',
  invalid_tool_catalog: '工具目录项无效，请刷新工具目录。',
  approval_mode_not_allowed: '审批模式为“需要人工审批”时至少绑定一个允许工具。',
  approval_required_for_high_risk: '包含高风险工具时审批模式必须为“需要人工审批”。',
  model_policy_required: '请选择模型引用。',
  model_policy_not_found: '所选模型引用不存在，请重新选择。',
  model_policy_kind_mismatch: '模型引用类型不匹配，请重新选择。',
  model_policy_disabled: '所选模型引用版本已停用，请重新选择。',
  invalid_model_policy_json: '模型引用内容无效，请重新选择。',
  model_candidates_required: '模型引用至少需要包含一个候选模型。',
  invalid_model_candidate: '模型候选配置无效，请重新选择模型引用。',
  route_provider_model_mismatch: '模型路由与提供方不匹配，请重新选择模型引用。',
  invalid_model_policy: '模型引用内容无效，请重新选择。',
  unknown_default_binding: '模型引用的默认候选不存在，请重新选择。',
  invalid_delivery_spec: '交付清单格式无效，请检查每项 key 和文件名。',
  invalid_delivery_spec_json: '交付清单无法读取，请重新编辑后重试。',
  required_delivery_missing: '交付清单需要至少一项必交交付物。',
  duplicate_delivery_key: '交付项 key 不能重复。',
}

export function serverFieldMessage(field: string, code: string): string {
  if (code === 'required' && field === 'name') return '请填写 Agent 名称。'
  if (code === 'required' && field === 'responsibility') return '请填写职责摘要。'
  if (code === 'required' && field === 'instructions') return '请填写系统指令。'
  return fieldCodeMessages[code] ?? '该字段校验未通过，请检查后重试。'
}

function mapFieldErrors(error: ApiError): AgentFieldIssue[] {
  return planFieldErrors(error.field_errors).map(issue => ({
    ...issue,
    message: serverFieldMessage(issue.field, issue.code),
  }))
}

function withFieldIssues(error: ApiError): AgentFieldIssue[] {
  return mapFieldErrors(error)
}

export function describeAgentError(error: unknown, fallback = '操作失败，请稍后重试。'): AgentErrorPresentation {
  const apiError = parseApiError(error)
  if (!apiError) {
    return {
      kind: 'unknown', message: fallback, fieldIssues: [], firstTarget: undefined, refreshRecommended: false,
    }
  }
  const fieldIssues = withFieldIssues(apiError)
  const firstTarget = fieldIssues[0]?.target
  const base = { fieldIssues, firstTarget, diagnosticId: apiError.diagnostic_id }
  switch (apiError.code) {
    case 'REVISION_CONFLICT':
      return {
        ...base, kind: 'revision', refreshRecommended: true,
        message: '配置已被其他操作更新，请刷新后重试；当前输入会保留。',
      }
    case 'AGENT_DRAFT_CONFLICT':
      return {
        ...base, kind: 'revision', refreshRecommended: true,
        message: '该 Agent 已有进行中的草稿，请刷新后继续编辑；当前输入会保留。',
      }
    case 'ROLE_FORBIDDEN':
    case 'ACCESS_DENIED':
    case 'CAPABILITY_REQUIRED':
      return {
        ...base, kind: 'forbidden', refreshRecommended: false,
        message: '当前角色无权管理 Agent（需要 Builder 或 Admin 的 agents.manage 能力）。',
      }
    case 'INVALID_AGENT_RELEASE':
      return {
        ...base, kind: 'validation', refreshRecommended: false,
        message: apiError.field_errors?.length
          ? '发布校验未通过，请修正标出的字段后重试。'
          : formatApiError(apiError, '发布校验未通过，请修正字段后重试。'),
      }
    case 'AGENT_READONLY':
      return {
        ...base, kind: 'readonly', refreshRecommended: false,
        message: '内置预设只读，不能编辑、发布或停用；可基于预设新建草稿。',
      }
    case 'AGENT_NOT_PUBLISHED':
      return { ...base, kind: 'not-published', refreshRecommended: false, message: '草稿尚未发布，不能停用或恢复。' }
    case 'AGENT_DISABLED':
      return { ...base, kind: 'disabled', refreshRecommended: false, message: '该 Agent 已停用，不能用于新任务。' }
    case 'AGENT_RELEASE_CONFLICT':
      return { ...base, kind: 'conflict', refreshRecommended: false, message: '版本发布发生冲突，请重试。' }
    case 'KEY_CONFLICT':
      return { ...base, kind: 'conflict', refreshRecommended: false, message: '请求键已用于不同内容，请重新提交。' }
    case 'RESOURCE_NOT_FOUND':
      return { ...base, kind: 'not-found', refreshRecommended: false, message: 'Agent 不存在或已被删除。' }
    case 'MALFORMED_REQUEST':
      return {
        ...base, kind: 'validation', refreshRecommended: false,
        message: '提交内容未通过格式校验，请检查必填与长度限制后重试。' + (apiError.field_errors?.length ? '' : ''),
      }
    default:
      return {
        ...base, kind: 'unknown', refreshRecommended: false,
        message: formatApiError(apiError, fallback),
      }
  }
}

export function describeAgentFieldErrors(
  errors: readonly { readonly field: string; readonly code: string }[],
): AgentFieldIssue[] {
  return errors.map(error => ({
    field: error.field,
    code: error.code,
    target: focusTargetForField(error.field),
    message: serverFieldMessage(error.field, error.code),
  }))
}

export function describeAgentCommandFailure(failure: CommandFailure): { rejected: string; uncertain: string } {
  if (!failure.error) return { rejected: failure.message, uncertain: failure.message }
  return {
    rejected: describeAgentError(failure.error).message,
    uncertain: failure.uncertain ? failure.message : describeAgentError(failure.error).message,
  }
}
