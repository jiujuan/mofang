// Agent lifecycle operations: disable and enable published agents with revision CAS and idempotent replay.
import {
  agentStatusResultSchema, disableAgentOperation, enableAgentOperation,
  type AgentStatusResult, type CommandMetadata, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { isBuiltinAgent } from '../agents/agent-policy.js'
import { operationCapabilities } from '../identity/capabilities.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'

export type AgentStatusDeps = ServiceDependencies

type LifecycleOperation =
  | typeof disableAgentOperation
  | typeof enableAgentOperation

function toStatusResult(
  agent: NonNullable<ReturnType<LocalTransaction['agents']['findAgent']>>,
): AgentStatusResult {
  if (agent.status !== 'active' && agent.status !== 'disabled') throw new PlatformError('AGENT_NOT_PUBLISHED')
  return agentStatusResultSchema.parse({
    agent_id: agent.id, status: agent.status, revision: agent.revision,
    disabled_at: agent.disabledAt === null ? null : new Date(agent.disabledAt).toISOString(),
  })
}

export function createAgentStatusOperations(deps: AgentStatusDeps) {
  const { transaction, clock, newId, hash } = deps

  function transition(
    session: LocalSession,
    raw: OperationInput<LifecycleOperation>,
    metadata: CommandMetadata,
    operation: LifecycleOperation,
  ): AgentStatusResult {
    const input = operation.input.parse(raw)
    const target = operation.name === disableAgentOperation.name ? 'disabled' : 'active'
    const requestHash = hash(JSON.stringify([input.agent_id, input.expected_revision]))
    return transaction(tx => {
      const actor = requireLocalActor(tx.identity.account(), session, operationCapabilities[operation.name])
      const previous = tx.requests.find(actor.actorId, operation.name, metadata.idempotency_key)
      if (previous) {
        if (previous.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
        return agentStatusResultSchema.parse(JSON.parse(previous.receiptJson))
      }
      const agent = tx.agents.findAgent(input.agent_id)
      if (!agent || agent.ownerId !== actor.actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
      if (isBuiltinAgent(agent.id)) throw new PlatformError('AGENT_READONLY')
      if (agent.status === 'draft' || agent.currentVersionId === null) throw new PlatformError('AGENT_NOT_PUBLISHED')
      if (agent.revision !== input.expected_revision) throw new PlatformError('REVISION_CONFLICT')

      const now = clock()
      let current = agent
      if (agent.status !== target) {
        const changed = target === 'disabled'
          ? tx.agents.disableAgent({
            agentId: agent.id, ownerId: actor.actorId, expectedRevision: agent.revision, disabledAt: now,
          })
          : tx.agents.enableAgent({ agentId: agent.id, ownerId: actor.actorId, expectedRevision: agent.revision })
        if (!changed) throw new PlatformError('REVISION_CONFLICT')
        const updated = tx.agents.findAgent(agent.id)
        if (!updated) throw new PlatformError('RESOURCE_NOT_FOUND')
        current = updated
      }
      const result = toStatusResult(current)
      tx.requests.add({
        id: newId(), actorId: actor.actorId, role: actor.activeRole, operation: operation.name,
        idempotencyKey: metadata.idempotency_key, requestHash, resourceId: agent.id,
        receiptJson: JSON.stringify(result), acceptedAt: now,
      })
      return result
    })
  }

  return {
    disableAgent(
      session: LocalSession,
      raw: OperationInput<typeof disableAgentOperation>,
      metadata: CommandMetadata,
    ): OperationOutput<typeof disableAgentOperation> {
      return transition(session, raw, metadata, disableAgentOperation)
    },
    enableAgent(
      session: LocalSession,
      raw: OperationInput<typeof enableAgentOperation>,
      metadata: CommandMetadata,
    ): OperationOutput<typeof enableAgentOperation> {
      return transition(session, raw, metadata, enableAgentOperation)
    },
  }
}

export type AgentStatusOperations = ReturnType<typeof createAgentStatusOperations>
