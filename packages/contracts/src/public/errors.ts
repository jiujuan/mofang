// Public operation error codes and localized messages shared by every transport.
import { z } from 'zod/v4'
import { idSchema, textSchema } from '../shared/fields.js'

// Keep new codes readable by older clients. Actions are selected from a local allowlist.
export const apiErrorSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  phase: textSchema,
  message: textSchema,
  field_errors: z.array(z.object({ field: textSchema, code: textSchema })).optional(),
  next_action: textSchema.optional(),
  diagnostic_id: idSchema,
})

export type ApiError = z.output<typeof apiErrorSchema>

const operationMessages = {
  MALFORMED_REQUEST: '请求格式无效。',
  INVALID_CURSOR: '分页游标已失效，请重新打开列表。',
  SESSION_EXPIRED: '本机会话已失效。',
  ACCESS_DENIED: '无法访问此操作。',
  ROLE_FORBIDDEN: '当前活动角色无权执行此操作。',
  ROLE_NOT_HELD: '当前账户未持有该角色。',
  SELF_APPROVAL_FORBIDDEN: '高风险操作不能由发起人本人批准。',
  APPROVAL_EXPIRED: '本次确认已过期，请重新发起工具调用。',
  APPROVAL_NOT_ALLOWED: '无法访问此确认请求。',
  APPROVAL_ALREADY_DECIDED: '该确认请求已经处理，请刷新后查看结果。',
  APPROVAL_INVALIDATED: '确认所绑定的参数或执行已变化，请重新发起工具调用。',
  RESOURCE_NOT_FOUND: '无法访问此资源。',
  CAPABILITY_REQUIRED: '当前平台暂未开放此操作。',
  KEY_CONFLICT: '该请求键已用于另一项操作内容。',
  REVISION_CONFLICT: '资源已更新，请刷新后再试。',
  EXECUTION_MISMATCH: '停止请求绑定的执行已不是当前轮执行，请刷新后重试。',
  REVIEW_NOT_ALLOWED: '当前执行状态不能接受该核查结论。',
  REVIEW_EVIDENCE_INVALID: '核查依据无效或与该执行无关。',
  REVIEW_EVIDENCE_INSUFFICIENT: '缺少足以支持该结论的可信依据，执行仍待确认。',
  TURN_NOT_SETTLED: '上一轮尚未结束，请等待完成后再继续。',
  TURN_AWAITING_CONFIRMATION: '上一轮状态待确认，暂时不能继续。',
  EXECUTION_NOT_RETRYABLE: '当前执行状态不允许重跑，请刷新后查看任务状态。',
  CONTEXT_LIMIT_EXCEEDED: '上下文超过允许范围，请精简消息或附件后重试。',
  INPUT_REF_UNAVAILABLE: '引用的附件已过期、无权访问或不可用。',
  INPUT_INVALID: '输入附件无效，请检查文件名或内容后重试。',
  INPUT_TOO_MANY: '附件数量超过上限，请减少后重试。',
  INPUT_TOO_LARGE: '附件大小超过上限，请压缩或减少后重试。',
  INPUT_UNSUPPORTED_TYPE: '附件类型不支持，请更换文件后重试。',
  INPUT_NAME_CONFLICT: '附件存在重名，请改名后重试。',
  VERSION_CHANGED: 'Agent 发布版本已更新，请刷新后重新选择。',
  INVALID_MODEL_BINDING: '模型选项与所选发布版本不匹配。',
  INVALID_AGENT_RELEASE: 'Agent 发布配置校验未通过，请修正字段错误后重试。',
  AGENT_RELEASE_CONFLICT: 'Agent 版本发布发生冲突，请重试。',
  MODEL_ACCESS_RESTRICTED: '所选模型当前不可用，请查看运行摘要。',
  PLATFORM_UNAVAILABLE: '本机平台连接已中断。',
  PLATFORM_TIMEOUT: '本机平台响应超时。',
  ARTIFACT_UNAVAILABLE: '成果文件不可用或未通过完整性核验。',
  ARTIFACT_TICKET_INVALID: '本次文件读取已失效，请重新打开或另存。',
  ARTIFACT_PREVIEW_UNSUPPORTED: '该成果类型不支持在线预览，请使用另存下载。',
  ARTIFACT_PREVIEW_TOO_LARGE: '成果超出在线预览大小或行数上限，请使用另存下载。',
  ARTIFACT_SAVE_FAILED: '无法写入所选位置，请选择其他位置后重试。',
  ARTIFACT_COPY_FAILED: '无法将成果复制到剪贴板，请重试。',
  RETRY_NOT_ALLOWED: '当前交付状态不允许重传，或原执行尚未确认结束。',
  SOURCE_UNAVAILABLE: '原交付源文件已失效或完整性核验失败，无法重传。',
  DIRECTORY_UNTRUSTED: '工作空间目录尚未信任，请先确认信任后再试。',
  DIRECTORY_UNAVAILABLE: '工作空间目录当前不可用，请检查目录或重新选择。',
  DIRECTORY_GRANT_INVALID: '目录授权凭据无效或已过期，请重新选择目录。',
  DIRECTORY_BUSY: '该目录当前正被其他执行占用，请稍后重试。',
  WORKSPACE_CONFLICT: '工作空间目录绑定发生冲突，请核对后重试。',
  WORKSPACE_RECOVERY_REQUIRED: '文件回写中断，请核对已写入项后结束恢复。',
  GIT_UNAVAILABLE: '当前环境不支持 Git 工作副本，请改用其他隔离方式。',
  WORKSPACE_LIMIT_EXCEEDED: '工作空间目录内容超过副本容量限制，请缩小目录后重试。',
  WORKSPACE_PATH_REJECTED: '工作空间目录包含不支持的链接或路径，无法安全准备副本。',
  WORKSPACE_EDIT_UNSUPPORTED: '当前引擎组合不支持受控文件写入，无法执行需要编辑的任务。',
  WORKSPACE_PROVISION_FAILED: '无法准备工作空间副本，请检查目录后重试。',
  INTERNAL_ERROR: '本机平台暂时无法完成请求。',
} as const

export type OperationErrorCode = keyof typeof operationMessages
export const operationErrorCodes = Object.keys(operationMessages) as OperationErrorCode[]

// Contract-authored Chinese message for an error code; callers keep their own fallback for unknown codes.
export function operationErrorMessage(code: string): string | undefined {
  return operationMessages[code as OperationErrorCode]
}

// Single exhaustive map from operation error codes to HTTP statuses shared by every route.
export const operationHttpStatus = {
  MALFORMED_REQUEST: 400,
  INVALID_CURSOR: 400,
  SESSION_EXPIRED: 401,
  ACCESS_DENIED: 403,
  ROLE_FORBIDDEN: 403,
  ROLE_NOT_HELD: 409,
  SELF_APPROVAL_FORBIDDEN: 403,
  APPROVAL_EXPIRED: 409,
  APPROVAL_NOT_ALLOWED: 403,
  APPROVAL_ALREADY_DECIDED: 409,
  APPROVAL_INVALIDATED: 409,
  RESOURCE_NOT_FOUND: 404,
  CAPABILITY_REQUIRED: 403,
  KEY_CONFLICT: 409,
  REVISION_CONFLICT: 409,
  EXECUTION_MISMATCH: 409,
  REVIEW_NOT_ALLOWED: 409,
  REVIEW_EVIDENCE_INVALID: 422,
  REVIEW_EVIDENCE_INSUFFICIENT: 422,
  TURN_NOT_SETTLED: 409,
  TURN_AWAITING_CONFIRMATION: 409,
  EXECUTION_NOT_RETRYABLE: 409,
  CONTEXT_LIMIT_EXCEEDED: 422,
  INPUT_REF_UNAVAILABLE: 422,
  INPUT_INVALID: 422,
  INPUT_TOO_MANY: 422,
  INPUT_TOO_LARGE: 422,
  INPUT_UNSUPPORTED_TYPE: 422,
  INPUT_NAME_CONFLICT: 422,
  VERSION_CHANGED: 409,
  INVALID_MODEL_BINDING: 409,
  INVALID_AGENT_RELEASE: 422,
  AGENT_RELEASE_CONFLICT: 409,
  MODEL_ACCESS_RESTRICTED: 409,
  PLATFORM_UNAVAILABLE: 503,
  PLATFORM_TIMEOUT: 504,
  ARTIFACT_UNAVAILABLE: 404,
  ARTIFACT_TICKET_INVALID: 403,
  ARTIFACT_PREVIEW_UNSUPPORTED: 422,
  ARTIFACT_PREVIEW_TOO_LARGE: 413,
  ARTIFACT_SAVE_FAILED: 500,
  ARTIFACT_COPY_FAILED: 500,
  RETRY_NOT_ALLOWED: 409,
  SOURCE_UNAVAILABLE: 404,
  DIRECTORY_UNTRUSTED: 403,
  DIRECTORY_UNAVAILABLE: 409,
  DIRECTORY_GRANT_INVALID: 403,
  DIRECTORY_BUSY: 409,
  WORKSPACE_CONFLICT: 409,
  WORKSPACE_RECOVERY_REQUIRED: 409,
  GIT_UNAVAILABLE: 422,
  WORKSPACE_LIMIT_EXCEEDED: 422,
  WORKSPACE_PATH_REJECTED: 422,
  WORKSPACE_EDIT_UNSUPPORTED: 422,
  WORKSPACE_PROVISION_FAILED: 500,
  INTERNAL_ERROR: 500,
} as const satisfies Record<OperationErrorCode, number>

export function operationFailure(request_id: string, trace_id: string, code: OperationErrorCode, phase: 'transport' | 'platform',
  checkReceipt = false, fieldErrors?: readonly { field: string; code: string }[],
) {
  const error: ApiError = {
    code, phase, message: operationMessages[code], diagnostic_id: trace_id,
    ...(fieldErrors?.length ? { field_errors: [...fieldErrors] } : {}),
    ...(checkReceipt ? { next_action: 'lookup_request' } : {}),
  }
  return { request_id, trace_id, ok: false as const, error }
}
