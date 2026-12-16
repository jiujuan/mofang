// Runtime engine, capability, health and fixed-version compatibility contracts shared by adapter and catalog.
import { z } from 'zod/v4'

export const runtimeKindSchema = z.enum(['pi', 'codex'])
export const runtimeEngineSchema = z.enum(['pi_rpc', 'codex_app_server'])
export const capabilityStateSchema = z.enum(['native', 'emulated', 'degraded', 'unsupported', 'unknown'])
export const healthStateSchema = z.enum(['available', 'degraded', 'disconnected', 'unavailable'])
export const versionTextSchema = z.string().regex(/^\d+\.\d+\.\d+$/)

export const runtimeCapabilitiesSchema = z.strictObject({
  input: capabilityStateSchema.optional(),
  events: capabilityStateSchema.optional(),
  interrupt: capabilityStateSchema.optional(),
  file_delivery: capabilityStateSchema.optional(),
  session_binding: capabilityStateSchema.optional(),
  approval: capabilityStateSchema.optional(),
  tools: capabilityStateSchema.optional(),
})

// Probe metadata is emitted by every current adapter; older fixtures without it remain readable.
export const runtimeProbeInfoFields = {
  engine: runtimeEngineSchema.optional(),
  engine_version: versionTextSchema.optional(),
  adapter_version: versionTextSchema.optional(),
  protocol_version: z.string().trim().min(1).max(32).optional(),
  capabilities: runtimeCapabilitiesSchema.optional(),
  health: healthStateSchema.optional(),
  compatible: z.boolean().optional(),
}

export const runtimeProbeInfoSchema = z.strictObject(runtimeProbeInfoFields)

/**
 * 引擎公共配置的唯一人工编辑源：Codex / Pi / 未来引擎的版本、协议与能力声明都在这里维护。
 *
 * 背景：一次 Codex 版本升级曾要在门控、契约、探测兜底与测试夹具里同步改五处，漏改任何一处
 * 都会让 matrix 与 runtime 行为不一致。这里收敛为一份，其余模块只做派生引用，不允许再写
 * 第二份字面量。测试里的反例值（如 0.51.0）是刻意保留的独立样本，用于反向验证漂移，不得引用本对象。
 *
 * 字段含义：
 * - engine：进程探测返回的引擎标识；平台据此判定引擎身份是否匹配矩阵，错配即拒绝执行。
 * - engineVersion：固定兼容矩阵认可的三段式引擎版本。它驱动启动门控、探测的 compatible 判定
 *   和目录可用性，不是「本机装了什么」的动态值。升级前必须先用只读 initialize 握手确认
 *   目标版本仍支持 protocolVersion，再改这里；未验证的版本不能写进矩阵。
 * - adapterVersion：随 initialize 上报的适配器版本；变更表示客户端与引擎的交互语义变化，
 *   会同时影响启动与只读探测。
 * - protocolVersion：JSON-RPC 握手协议版本，按字符串严格比较；引擎返回其它值时拒绝启动，
 *   因为输入事件与交付语义绑定在该协议上，不做隐式降级。
 * - capabilities：适配器实际提供的能力状态；native 之外的 emulated / degraded 都视为不满足必需能力。
 * - minimumMagpieVersion / excludedMagpieVersions / routes：仅 Pi 使用。网关版本只作下限与
 *   已知坏版本黑名单，不再是精确 pin；是否可用由身份、目录与命令格式契约决定。
 *   routes 是允许进入候选目录的模型清单，决定哪些路由可被选中。
 */
export const engineConfig = {
  codex: {
    engine: 'codex_app_server',
    // 2026-12-16 更新为本机探测到的最新版：Roaming 全局包 0.171.0 与其 vendored 二进制一致。
    // E: 盘的 0.92.0（PATH 首个命中）与独立 exe 0.132.0 都是旧安装，不再作为交付基线。
    engineVersion: '0.171.0',
    adapterVersion: '1.0.0',
    protocolVersion: '1',
    capabilities: {
      input: 'native', events: 'native', interrupt: 'native', file_delivery: 'native',
      session_binding: 'native', approval: 'unsupported', tools: 'unsupported',
    },
  },
  pi: {
    engine: 'pi_rpc',
    // Pi CLI 版本由 findPi() 精确匹配，不用「大于等于」；本机实测为 1.10.0。
    engineVersion: '1.10.0',
    adapterVersion: '1.0.0',
    protocolVersion: '1',
    capabilities: {
      input: 'native', events: 'native', interrupt: 'native', file_delivery: 'native',
      // Pi 的会话绑定依赖网关透传，按降级处理，不进入必需能力集合。
      session_binding: 'degraded', approval: 'unsupported', tools: 'unsupported',
    },
    // Magpie 从「精确版本 pin」改为契约制：版本只划下限，是否放行由行为契约决定。
    // 下限取已知支持该契约的最早版本；低于它的网关连身份/目录契约都可能不同，直接拒绝。
    // 升级 Magpie 时通常无需改这里：新版只要通过身份、目录、命令格式与路由契约即自动可用。
    // 只有确认某个具体版本破坏了契约（且无法靠探测识别）才加入 excludedMagpieVersions。
    minimumMagpieVersion: '0.1.6378',
    excludedMagpieVersions: [] as readonly string[],
    routes: [
      'deepseek/deepseek-flash', 'deepseek/deepseek-v4-flash',
      'deepseek/deepseek-v4-pro', 'deepseek/deepseek-v4-pro[1M]',
      'agnes-cn/agnes-2.5-flash', 'agnes-cn/agnes-3.0-flash', 'agnes/agnes-3.0-flash',
      'agnes-plugin/agnes-2.5-flash', 'agnes-plugin/agnes-3.0-flash',
    ],
  },
} as const

// 固定兼容矩阵由 engineConfig 派生，保持原有 snake_case 对外形状不变。
// compatible 恒为 true：这里列出的就是经过验证、允许生产执行的组合，不表达「任意版本可用」。
export const runtimeMatrixByKind = {
  pi: {
    runtime: 'pi',
    engine: engineConfig.pi.engine,
    engine_version: engineConfig.pi.engineVersion,
    adapter_version: engineConfig.pi.adapterVersion,
    protocol_version: engineConfig.pi.protocolVersion,
    capabilities: engineConfig.pi.capabilities,
  },
  codex: {
    runtime: 'codex',
    engine: engineConfig.codex.engine,
    engine_version: engineConfig.codex.engineVersion,
    adapter_version: engineConfig.codex.adapterVersion,
    protocol_version: engineConfig.codex.protocolVersion,
    capabilities: engineConfig.codex.capabilities,
  },
} as const

export const runtimeCompatibilityMatrix = Object.freeze([
  Object.freeze({ ...runtimeMatrixByKind.pi, compatible: true }),
  Object.freeze({ ...runtimeMatrixByKind.codex, compatible: true }),
])

// 执行前逐项核对的能力下限：emulated / degraded / unknown 一律拒绝，不是全部能力枚举。
export const requiredRuntimeCapabilities = ['input', 'events', 'interrupt', 'file_delivery'] as const

export type RuntimeKind = z.output<typeof runtimeKindSchema>
export type RuntimeEngine = z.output<typeof runtimeEngineSchema>
export type CapabilityState = z.output<typeof capabilityStateSchema>
export type HealthState = z.output<typeof healthStateSchema>
export type RuntimeCapabilities = z.output<typeof runtimeCapabilitiesSchema>
export type RuntimeProbeInfo = z.output<typeof runtimeProbeInfoSchema>
export type RequiredRuntimeCapability = typeof requiredRuntimeCapabilities[number]
