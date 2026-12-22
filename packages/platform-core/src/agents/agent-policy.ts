// Built-in preset identity rules shared by agent draft, publication and lifecycle use cases.
const builtinAgentIds = ['pi', 'codex'] as const

export type BuiltinAgentId = (typeof builtinAgentIds)[number]

export function isBuiltinAgent(agentId: string): agentId is BuiltinAgentId {
  return (builtinAgentIds as readonly string[]).includes(agentId)
}
