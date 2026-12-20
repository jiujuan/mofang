import type { AgentRunSummary, ModelCandidate } from '@mofang/contracts/public'

export interface AgentRunState {
  agent: { agent_id: string; agent_version_id: string; label: string }
  summary: AgentRunSummary | undefined
  loading: boolean
  error: unknown
}

export interface ModelGroup {
  provider: string
  label: string
  models: ModelCandidate[]
}

export function groupModelCandidates(models: ModelCandidate[], query: string): ModelGroup[] {
  const keyword = query.trim().toLowerCase()
  const groups = new Map<string, ModelGroup>()
  for (const model of models) {
    const { provider, provider_label, model_label, model: modelId } = model.selection
    if (keyword && ![model_label, provider_label, modelId, provider].some(text => text.toLowerCase().includes(keyword))) continue
    const group = groups.get(provider) ?? { provider, label: provider_label, models: [] }
    group.models.push(model)
    groups.set(provider, group)
  }
  return [...groups.values()]
}

export function defaultEffort(candidate: ModelCandidate | undefined) {
  const options = candidate?.effort_options ?? []
  const preferred = candidate?.default_effort_id
  return options.find(option => option.id === preferred)?.id ?? options[0]?.id ?? ''
}

export function resolveEffort(candidate: ModelCandidate | undefined, current: string) {
  const options = candidate?.effort_options ?? []
  return options.some(option => option.id === current) ? current : defaultEffort(candidate)
}
