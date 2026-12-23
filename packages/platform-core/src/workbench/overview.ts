// Pure module-health card projection for the workbench overview: capability-filtered visibility, capsule status and metrics.
import type {
  IdentityCapability, RuntimeOverviewResult, WorkbenchModuleCard, WorkbenchTabCounts,
} from '@mofang/contracts/public'

export interface ModuleHealthContext {
  capabilities: readonly IdentityCapability[]
  tabs: WorkbenchTabCounts
  abnormalTasks: number
  pendingApprovals: number
  highRiskApprovals: number
  ownedAgents: number
  activeAgents: number
  runtime: RuntimeOverviewResult | undefined
  auditRecent: number
  auditFailed: number
}

const DAY_MS = 86_400_000

export function auditWindowStart(now: number): number {
  return now - DAY_MS
}

// Runtime failure degrades only its own module card; task KPI and other modules are unaffected.
export function runtimeModuleCard(runtime: RuntimeOverviewResult | undefined): WorkbenchModuleCard {
  const target: WorkbenchModuleCard['target'] = { kind: 'admin', section: 'runtime' }
  if (!runtime) {
    return {
      module: 'runtime', status: 'degraded', target,
      metrics: [{ label: '可用引擎', value: '—' }, { label: '冷却模型', value: '—' }, { label: '受限模型', value: '—' }],
    }
  }
  const readyEngines = runtime.engines.filter(engine => engine.status === 'ready').length
  const cooldownModels = runtime.models.filter(model => model.status === 'cooldown').length
  const restrictedModels = runtime.models.filter(model => model.status === 'restricted').length
  const unavailableEngine = runtime.engines.some(engine => engine.status === 'unavailable' || engine.status === 'incompatible')
  const degradedEngine = runtime.engines.some(engine => engine.status === 'degraded')
  const status = unavailableEngine ? 'degraded' : degradedEngine || cooldownModels > 0 || restrictedModels > 0 ? 'attention' : 'normal'
  return {
    module: 'runtime', status, target,
    metrics: [
      { label: '可用引擎', value: `${readyEngines}/${runtime.engines.length}` },
      { label: '冷却模型', value: cooldownModels },
      { label: '受限模型', value: restrictedModels },
    ],
  }
}

// Only modules granted to the active role are emitted; admin targets require the matching admin capability.
export function projectModuleCards(context: ModuleHealthContext): WorkbenchModuleCard[] {
  const has = (capability: IdentityCapability) => context.capabilities.includes(capability)
  const cards: WorkbenchModuleCard[] = []

  if (has('workbench.use')) {
    cards.push({
      module: 'tasks',
      status: context.abnormalTasks > 0 ? 'attention' : 'normal',
      metrics: [
        { label: '任务总数', value: context.tabs.all },
        { label: '进行中', value: context.tabs.in_progress },
        { label: '异常', value: context.abnormalTasks },
      ],
      target: { kind: 'workbench', tab: 'all' },
    })
  }

  if (has('agents.read')) {
    cards.push({
      module: 'agents',
      status: 'normal',
      metrics: [
        { label: '已发布 Agent', value: context.activeAgents },
        { label: '自有 Agent', value: context.ownedAgents },
      ],
      target: has('agents.manage') ? { kind: 'admin', section: 'agents' } : { kind: 'workbench' },
    })
  }

  if (has('runtime.manage')) cards.push(runtimeModuleCard(context.runtime))

  if (has('approval.confirm')) {
    cards.push({
      module: 'approvals',
      status: context.pendingApprovals > 0 ? 'attention' : 'normal',
      metrics: [
        { label: '待我确认', value: context.pendingApprovals },
        { label: '高风险待办', value: context.highRiskApprovals },
      ],
      target: has('approval.review') ? { kind: 'admin', section: 'approvals' } : { kind: 'workbench', tab: 'pending' },
    })
  }

  if (has('workbench.use')) {
    cards.push({
      module: 'deliveries',
      status: context.tabs.delivery_failed > 0 ? 'degraded' : 'normal',
      metrics: [
        { label: '已交付', value: context.tabs.delivered },
        { label: '交付失败', value: context.tabs.delivery_failed },
      ],
      target: { kind: 'workbench', tab: context.tabs.delivery_failed > 0 ? 'delivery_failed' : 'delivered' },
    })
  }

  if (has('audit.read')) {
    cards.push({
      module: 'audit',
      status: context.auditFailed > 0 ? 'attention' : 'normal',
      metrics: [
        { label: '近24h审计', value: context.auditRecent },
        { label: '失败记录', value: context.auditFailed },
      ],
      target: { kind: 'admin', section: 'audit' },
    })
  }

  return cards
}
