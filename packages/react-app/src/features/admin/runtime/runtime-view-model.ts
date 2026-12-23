// Pure presentation model for the Admin runtime health panel: labels, tones, banners, states and drawer content.
import type {
  RuntimeEngineKey, RuntimeEngineOverview, RuntimeEngineStatus, RuntimeModelReference, RuntimeModelStatus,
  RuntimeOverviewResult, RuntimeReprobeFailureCode,
} from '@mofang/contracts/public'
import { formatApiError, parseApiError, type CommandFailure } from '../../../lib/command-error.js'

export type RuntimeBadgeTone = 'success' | 'warning' | 'danger' | 'neutral'
export type RuntimePageState = 'forbidden' | 'loading' | 'error' | 'ready'
export type RuntimeDrawerTarget =
  | { kind: 'engine'; engine: RuntimeEngineKey }
  | { kind: 'model'; runtime: 'pi' | 'codex'; route: string }

export const RUNTIME_REDACTION_NOTE = '本页与诊断抽屉仅展示脱敏分类摘要，不包含原始日志、凭证、宿主路径或用户正文。'
export const RUNTIME_READONLY_PROBE_NOTE = '只读探测仅检查版本、协议握手与网关目录，不发送推理请求，也不修改引擎配置。'
export const RUNTIME_FORBIDDEN_MESSAGE = '当前活动角色无权查看能力与运行环境（需要 Admin 的 runtime.manage 能力）。'
export const RUNTIME_EMPTY_MODEL_MESSAGE = '当前尚未发现模型引用。请确认已初始化 Pi / Codex 模型策略，或稍后重新探测。'

export const runtimeEngineLabels: Record<RuntimeEngineKey, string> = {
  pi: 'Pi', codex: 'Codex', magpie: 'Magpie 网关',
}

export const runtimeEngineStatusLabels: Record<RuntimeEngineStatus, string> = {
  ready: '可用', degraded: '降级', unavailable: '不可用', incompatible: '不兼容',
}

export const runtimeModelStatusLabels: Record<RuntimeModelStatus, string> = {
  available: '可用', catalog_only: '仅目录', inference_verified: '推理已验证', cooldown: '冷却中', restricted: '受限',
}

export const runtimeEngineStatusTones: Record<RuntimeEngineStatus, RuntimeBadgeTone> = {
  ready: 'success', degraded: 'warning', unavailable: 'danger', incompatible: 'danger',
}

export const runtimeModelStatusTones: Record<RuntimeModelStatus, RuntimeBadgeTone> = {
  available: 'success', catalog_only: 'neutral', inference_verified: 'success', cooldown: 'warning', restricted: 'danger',
}

const modelReasonLabels: Readonly<Record<string, string>> = {
  gateway_unavailable: '网关不可用',
  model_unavailable: '模型未在当前网关目录开放',
  runtime_incompatible: '运行引擎未就绪或不兼容',
  not_verified: '尚未完成可用性验证',
  authentication_failed: '认证失败',
  permission_denied: '权限不足',
  quota_exhausted: '配额已用尽',
  request_failed: '推理请求失败',
  routing_unsafe: '路由存在回退风险（非精确绑定）',
  routing_unverified: '路由绑定未核实',
  rate_limited: '触发限流，处于冷却期',
}

const scopeLabels: Readonly<Record<string, string>> = {
  route: '当前路由', provider: '供应商', account: '账号', shared_quota: '共享配额', gateway: '整个网关',
}

export function modelReasonLabel(reason: string | null): string {
  return reason === null ? '无异常原因记录' : (modelReasonLabels[reason] ?? reason)
}

export function modelScopeLabel(scope: string | null): string {
  return scope === null ? '' : (scopeLabels[scope] ?? scope)
}

export function formatRuntimeTime(value: string | null): string {
  if (!value) return '尚未成功探测'
  const time = Date.parse(value)
  return Number.isNaN(time) ? '尚未成功探测' : new Date(time).toLocaleString()
}

export function modelCooldownText(item: Pick<RuntimeModelReference, 'status' | 'cooldown_until'>): string {
  if (item.status === 'cooldown') {
    return item.cooldown_until ? `冷却截止：${formatRuntimeTime(item.cooldown_until)}` : '冷却中（截止时间未知）'
  }
  if (item.status === 'restricted') {
    return item.cooldown_until ? `限制截止时间：${formatRuntimeTime(item.cooldown_until)}` : '未设置自动恢复时间'
  }
  return '—'
}

export function canManageRuntime(capabilities: readonly string[] | undefined): boolean {
  return capabilities?.includes('runtime.manage') ?? false
}

export function isRuntimePermissionError(error: unknown): boolean {
  const apiError = parseApiError(error)
  return !!apiError && ['ROLE_FORBIDDEN', 'ACCESS_DENIED', 'CAPABILITY_REQUIRED'].includes(apiError.code)
}

export function runtimePageState(input: {
  canManage: boolean
  isPending: boolean
  isError: boolean
  error?: unknown
  hasData: boolean
}): RuntimePageState {
  if (!input.canManage || (input.isError && isRuntimePermissionError(input.error))) return 'forbidden'
  if (input.isError && !input.hasData) return 'error'
  if (input.isPending && !input.hasData) return 'loading'
  return 'ready'
}

export function runtimeErrorMessage(error: unknown): string {
  return formatApiError(error, '无法读取运行环境状态，请稍后重试。')
}

export function describeRuntimeCommandFailure(failure: CommandFailure): { rejected: string; uncertain: string } {
  if (failure.error && ['ROLE_FORBIDDEN', 'ACCESS_DENIED', 'CAPABILITY_REQUIRED'].includes(failure.error.code)) {
    return { rejected: RUNTIME_FORBIDDEN_MESSAGE, uncertain: failure.message }
  }
  return { rejected: failure.message, uncertain: failure.message }
}

// Top degradation notices cover non-ready engines/gateway and actively cooling or restricted model references.
export function degradationNotices(overview: RuntimeOverviewResult | undefined): string[] {
  if (!overview) return []
  const notices: string[] = []
  for (const engine of overview.engines) {
    if (engine.status === 'ready') continue
    if (engine.engine === 'magpie' && engine.status_reason === 'gateway_cooldown') {
      notices.push('Magpie 网关冷却期间排队任务暂不投递；冷却解除后可点击「重新探测」确认恢复。')
      continue
    }
    notices.push(`${runtimeEngineLabels[engine.engine]}（${runtimeEngineStatusLabels[engine.status]}）：${engine.impact}`)
  }
  const gatewayCooling = overview.models.some(item => item.status === 'cooldown' && item.scope === 'gateway')
  if (gatewayCooling && !notices.some(text => text.includes('Magpie 网关冷却'))) {
    notices.push('Magpie 网关冷却期间排队任务暂不投递。')
  }
  const cooling = overview.models.filter(item => item.status === 'cooldown').length
  const restricted = overview.models.filter(item => item.status === 'restricted').length
  if (cooling > 0 || restricted > 0) {
    notices.push(`部分模型引用当前受限或冷却中（冷却 ${cooling} 项、受限 ${restricted} 项），提交前请确认所选模型状态。`)
  }
  return notices
}

export const reprobeFailureMessages: Record<RuntimeReprobeFailureCode, string> = {
  PLATFORM_UNAVAILABLE: '重新探测未完成：本机运行进程或网关连接不可用。已保留上次探测状态，请稍后重试。',
  PLATFORM_TIMEOUT: '重新探测超时：响应超过等待时限。已保留上次探测状态，请稍后重试。',
  INTERNAL_ERROR: '重新探测失败：平台内部错误。已保留上次探测状态，请稍后重试。',
}

export function reprobeResultNotice(result: { probe_ok: boolean; failure_code: RuntimeReprobeFailureCode | null } | undefined): string | null {
  if (!result || result.probe_ok) return null
  return reprobeFailureMessages[result.failure_code ?? 'PLATFORM_UNAVAILABLE']
}

export interface RuntimeDrawerContent {
  title: string
  subtitle: string
  status: RuntimeEngineStatus | RuntimeModelStatus
  statusLabel: string
  tone: RuntimeBadgeTone
  version: string | null
  probedAt: string | null
  detailLines: { label: string; value: string }[]
  diagnosticId: string | null
}

// Resolves the selected engine card or model row into the right-side redacted diagnostics drawer model.
export function resolveRuntimeDrawer(overview: RuntimeOverviewResult | undefined, target: RuntimeDrawerTarget | undefined): RuntimeDrawerContent | null {
  if (!overview || !target) return null
  if (target.kind === 'engine') {
    const engine = overview.engines.find(item => item.engine === target.engine)
    if (!engine) return null
    return engineDrawerContent(engine)
  }
  const model = overview.models.find(item => item.runtime === target.runtime && item.route === target.route)
  if (!model) return null
  return {
    title: `${model.model_label}（${runtimeEngineLabels[model.runtime]}）`,
    subtitle: model.route,
    status: model.status,
    statusLabel: runtimeModelStatusLabels[model.status],
    tone: runtimeModelStatusTones[model.status],
    version: null,
    probedAt: overview.probed_at,
    detailLines: [
      { label: '运行时 / 路由', value: `${runtimeEngineLabels[model.runtime]} · ${model.route}` },
      { label: '访问状态', value: runtimeModelStatusLabels[model.status] },
      { label: '原因', value: `${modelReasonLabel(model.reason)}${modelScopeLabel(model.scope) ? `（范围：${modelScopeLabel(model.scope)}）` : ''}` },
      { label: '冷却 / 恢复时间', value: modelCooldownText(model) },
      { label: '最近探测时间', value: formatRuntimeTime(overview.probed_at) },
    ],
    diagnosticId: model.diagnostic_id,
  }
}

function engineDrawerContent(engine: RuntimeEngineOverview): RuntimeDrawerContent {
  return {
    title: runtimeEngineLabels[engine.engine],
    subtitle: engine.engine === 'magpie' ? '网关组件' : '运行引擎',
    status: engine.status,
    statusLabel: runtimeEngineStatusLabels[engine.status],
    tone: runtimeEngineStatusTones[engine.status],
    version: engine.version,
    probedAt: engine.probed_at,
    detailLines: [
      { label: '版本', value: engine.version ?? '未知版本' },
      ...(engine.adapter_version ? [{ label: '适配器版本', value: engine.adapter_version }] : []),
      ...(engine.protocol_version ? [{ label: '协议版本', value: engine.protocol_version }] : []),
      { label: '状态分类码', value: engine.status_reason ?? '无异常分类码' },
      { label: '最近探测时间', value: formatRuntimeTime(engine.probed_at) },
      { label: '影响范围', value: engine.impact },
    ],
    diagnosticId: engine.diagnostic_id,
  }
}
