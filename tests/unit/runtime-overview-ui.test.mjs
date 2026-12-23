import assert from 'node:assert/strict'
import { test } from 'node:test'
import { operationFailure, runtimeOverviewResultSchema } from '@mofang/contracts/public'
import {
  RUNTIME_EMPTY_MODEL_MESSAGE, RUNTIME_FORBIDDEN_MESSAGE, RUNTIME_REDACTION_NOTE, RUNTIME_READONLY_PROBE_NOTE,
  runtimeEngineLabels, runtimeEngineStatusLabels, runtimeModelStatusLabels,
  runtimeEngineStatusTones, runtimeModelStatusTones,
  modelReasonLabel, modelScopeLabel, formatRuntimeTime, modelCooldownText,
  canManageRuntime, isRuntimePermissionError, runtimePageState, runtimeErrorMessage, describeRuntimeCommandFailure,
  degradationNotices, reprobeFailureMessages, reprobeResultNotice, resolveRuntimeDrawer,
} from '@mofang/react-app/features/admin/runtime/runtime-view-model'
import {
  resolveAdminView, visibleAdminMenus, canAccessAdminSection,
} from '@mofang/react-app/features/admin/admin-menu'
import {
  auditObjectTypeLabels, auditOperationLabel, auditOutcomeLabel, auditReasonLabel,
} from '@mofang/react-app/features/admin/audit/audit-presentation'
import fixtures from '../fixtures/contracts/v1.json' with { type: 'json' }

const base = runtimeOverviewResultSchema.parse(fixtures.runtimeOverview)
const apiError = code => operationFailure(
  'req-1', 'trace-1', code, 'platform', false, undefined,
).error

function withEngines(patchByKey) {
  return {
    ...base,
    engines: base.engines.map(item => ({ ...item, ...(patchByKey[item.engine] ?? {}) })),
  }
}

test('runtime menu visibility and capabilities require Admin runtime.manage', () => {
  const memberCaps = ['workbench.use', 'agents.read', 'identity.switch']
  const adminCaps = ['workbench.use', 'runtime.manage', 'audit.read', 'identity.switch']
  assert.equal(canManageRuntime(adminCaps), true)
  assert.equal(canManageRuntime(memberCaps), false)
  assert.equal(canManageRuntime(undefined), false)

  assert.equal(visibleAdminMenus(memberCaps).some(item => item.id === 'runtime'), false)
  assert.equal(canAccessAdminSection(memberCaps, 'runtime'), false)
  assert.equal(resolveAdminView(memberCaps, 'runtime').kind, 'no-admin')

  const builderCaps = ['agents.manage', 'identity.switch']
  assert.equal(resolveAdminView(builderCaps, 'runtime').kind, 'no-permission')

  assert.equal(visibleAdminMenus(adminCaps).some(item => item.id === 'runtime'), true)
  const resolved = resolveAdminView(adminCaps, 'runtime')
  assert.equal(resolved.kind, 'section')
  assert.equal(resolved.section.id, 'runtime')
})

test('engine and model status labels, tones and reasons cover every contract enum value', () => {
  assert.deepEqual(Object.keys(runtimeEngineStatusLabels), ['ready', 'degraded', 'unavailable', 'incompatible'])
  assert.deepEqual(Object.keys(runtimeEngineStatusTones), ['ready', 'degraded', 'unavailable', 'incompatible'])
  for (const status of ['ready', 'degraded', 'unavailable', 'incompatible']) {
    assert.ok(runtimeEngineStatusLabels[status].length > 0)
    assert.ok(['success', 'warning', 'danger', 'neutral'].includes(runtimeEngineStatusTones[status]))
  }
  assert.deepEqual(Object.keys(runtimeModelStatusLabels),
    ['available', 'catalog_only', 'inference_verified', 'cooldown', 'restricted'])
  assert.deepEqual(Object.keys(runtimeModelStatusTones),
    ['available', 'catalog_only', 'inference_verified', 'cooldown', 'restricted'])
  assert.equal(runtimeModelStatusLabels.catalog_only, '仅目录')
  assert.equal(runtimeModelStatusLabels.inference_verified, '推理已验证')
  assert.equal(runtimeModelStatusLabels.cooldown, '冷却中')
  assert.equal(runtimeModelStatusLabels.restricted, '受限')
  assert.deepEqual(Object.keys(runtimeEngineLabels), ['pi', 'codex', 'magpie'])

  const reasons = [
    'gateway_unavailable', 'model_unavailable', 'runtime_incompatible', 'not_verified',
    'authentication_failed', 'permission_denied', 'quota_exhausted', 'request_failed',
    'routing_unsafe', 'routing_unverified', 'rate_limited',
  ]
  for (const reason of reasons) {
    assert.notEqual(modelReasonLabel(reason), reason)
  }
  assert.equal(modelReasonLabel(null), '无异常原因记录')
  assert.equal(modelReasonLabel('unknown_future_code'), 'unknown_future_code')
  assert.equal(modelScopeLabel('gateway'), '整个网关')
  assert.equal(modelScopeLabel('shared_quota'), '共享配额')
  assert.equal(modelScopeLabel(null), '')
})

test('page states distinguish loading, empty, degraded, failure, forbidden and background errors without retry loops', () => {
  assert.equal(runtimePageState({ canManage: false, isPending: true, isError: false, hasData: false }), 'forbidden')
  assert.equal(runtimePageState({ canManage: false, isPending: false, isError: false, hasData: true }), 'forbidden')
  assert.equal(runtimePageState({ canManage: true, isPending: true, isError: false, hasData: false }), 'loading')
  assert.equal(runtimePageState({
    canManage: true, isPending: false, isError: true, error: new Error('network'), hasData: false,
  }), 'error')
  assert.equal(runtimePageState({
    canManage: true, isPending: false, isError: true, error: apiError('ROLE_FORBIDDEN'), hasData: false,
  }), 'forbidden')
  assert.equal(runtimePageState({
    canManage: true, isPending: false, isError: true, error: apiError('CAPABILITY_REQUIRED'), hasData: true,
  }), 'forbidden')
  assert.equal(runtimePageState({
    canManage: true, isPending: false, isError: true, error: new Error('refresh failed'), hasData: true,
  }), 'ready')
  assert.equal(runtimePageState({ canManage: true, isPending: true, isError: false, hasData: true }), 'ready')

  assert.equal(isRuntimePermissionError(apiError('ACCESS_DENIED')), true)
  assert.equal(isRuntimePermissionError(apiError('PLATFORM_TIMEOUT')), false)
  assert.equal(isRuntimePermissionError(new Error('offline')), false)
  assert.ok(runtimeErrorMessage(apiError('PLATFORM_TIMEOUT')).includes('trace-1'))
  assert.equal(runtimeErrorMessage(new Error('raw /host/secret')), '无法读取运行环境状态，请稍后重试。')

  const forbiddenFailure = describeRuntimeCommandFailure({
    error: apiError('ROLE_FORBIDDEN'), message: '角色无权执行', uncertain: false,
  })
  assert.equal(forbiddenFailure.rejected, RUNTIME_FORBIDDEN_MESSAGE)
  assert.ok(RUNTIME_FORBIDDEN_MESSAGE.includes('Admin'))
  assert.ok(RUNTIME_EMPTY_MODEL_MESSAGE.length > 0)
  assert.ok(RUNTIME_REDACTION_NOTE.includes('不包含原始日志、凭证、宿主路径或用户正文'))
  assert.ok(RUNTIME_READONLY_PROBE_NOTE.includes('不发送推理请求'))
})

test('degradation notices surface Magpie gateway cooldown, non-ready engines and model counts only', () => {
  assert.deepEqual(degradationNotices(undefined), [])
  const healthy = {
    ...base,
    models: base.models.map(item => ({ ...item, status: 'catalog_only', reason: null, cooldown_until: null })),
  }
  assert.deepEqual(degradationNotices(healthy), [])

  const coolingGateway = withEngines({
    magpie: { status: 'degraded', status_reason: 'gateway_cooldown' },
  })
  const gatewayNotices = degradationNotices(coolingGateway)
  assert.ok(gatewayNotices.some(text => text.includes('Magpie 网关冷却期间排队任务暂不投递')))
  assert.ok(gatewayNotices.some(text => text.includes('冷却 1 项、受限 0 项')))

  const mixed = degradationNotices(withEngines({
    pi: { status: 'incompatible', impact: 'Pi 版本不兼容影响。' },
  }))
  assert.ok(mixed.some(text => text.includes('Pi（不兼容）：Pi 版本不兼容影响。')))

  const gatewayScopedModels = degradationNotices({
    ...healthy,
    models: healthy.models.map((item, index) => ({
      ...item, status: index === 0 ? 'cooldown' : 'restricted', scope: 'gateway',
    })),
  })
  assert.ok(gatewayScopedModels.some(text => text.includes('Magpie 网关冷却期间排队任务暂不投递')))
  assert.ok(gatewayScopedModels.some(text => text.includes('冷却 1 项、受限 1 项')))
})

test('cooldown text, timestamps and reprobe failure notices handle null and error cases', () => {
  assert.equal(formatRuntimeTime(null), '尚未成功探测')
  assert.equal(formatRuntimeTime('not-a-date'), '尚未成功探测')
  assert.equal(formatRuntimeTime('2026-12-24T08:00:00.000Z'), new Date('2026-12-24T08:00:00.000Z').toLocaleString())

  assert.equal(modelCooldownText({ status: 'catalog_only', cooldown_until: null }), '—')
  assert.equal(modelCooldownText({ status: 'cooldown', cooldown_until: '2026-12-24T08:05:00.000Z' }),
    `冷却截止：${formatRuntimeTime('2026-12-24T08:05:00.000Z')}`)
  assert.equal(modelCooldownText({ status: 'restricted', cooldown_until: null }), '未设置自动恢复时间')

  assert.equal(reprobeResultNotice(undefined), null)
  assert.equal(reprobeResultNotice({ probe_ok: true, failure_code: null }), null)
  for (const code of ['PLATFORM_UNAVAILABLE', 'PLATFORM_TIMEOUT', 'INTERNAL_ERROR']) {
    const text = reprobeResultNotice({ probe_ok: false, failure_code: code })
    assert.equal(text, reprobeFailureMessages[code])
    assert.ok(text.includes('已保留上次探测状态'))
  }
  assert.equal(reprobeResultNotice({ probe_ok: false, failure_code: null }), reprobeFailureMessages.PLATFORM_UNAVAILABLE)
})

test('diagnostics drawer model resolves engine and model targets and preserves null diagnostic ids', () => {
  const engineDrawer = resolveRuntimeDrawer(base, { kind: 'engine', engine: 'pi' })
  assert.equal(engineDrawer.title, 'Pi')
  assert.equal(engineDrawer.statusLabel, '可用')
  assert.equal(engineDrawer.tone, 'success')
  assert.equal(engineDrawer.version, '1.10.0')
  assert.equal(engineDrawer.diagnosticId, 'diag-rt-pi')
  assert.ok(engineDrawer.detailLines.some(line => line.label === '影响范围'))

  const noDiagEngine = resolveRuntimeDrawer(base, { kind: 'engine', engine: 'codex' })
  assert.equal(noDiagEngine.diagnosticId, null)

  const model = base.models[1]
  const modelDrawer = resolveRuntimeDrawer(base, { kind: 'model', runtime: 'pi', route: model.route })
  assert.equal(modelDrawer.status, 'cooldown')
  assert.equal(modelDrawer.statusLabel, '冷却中')
  assert.equal(modelDrawer.tone, 'warning')
  assert.equal(modelDrawer.diagnosticId, null)
  assert.ok(modelDrawer.detailLines.some(line => line.label === '原因' && line.value.includes('范围：当前路由')))
  assert.ok(modelDrawer.detailLines.some(line => line.label === '冷却 / 恢复时间' && line.value.includes('冷却截止')))

  assert.equal(resolveRuntimeDrawer(base, undefined), null)
  assert.equal(resolveRuntimeDrawer(undefined, { kind: 'engine', engine: 'pi' }), null)
  assert.equal(resolveRuntimeDrawer(base, { kind: 'model', runtime: 'pi', route: 'agnes/unknown' }), null)
})

test('audit presentation labels runtime.reprobe entries and redaction fields consistently', () => {
  assert.ok(auditOperationLabel('runtime.reprobe').includes('重新探测运行环境'))
  assert.equal(auditObjectTypeLabels.runtime, '运行环境')
  assert.equal(auditOutcomeLabel('succeeded'), '探测成功')
  assert.equal(auditOutcomeLabel('failed'), '探测未完成')
  assert.ok(auditReasonLabel('read_only_probe').includes('未发送推理请求'))
  assert.equal(auditReasonLabel('PLATFORM_TIMEOUT'), '探测超时')
  assert.equal(auditReasonLabel('PLATFORM_UNAVAILABLE'), '探测通道或网关连接不可用')
})
