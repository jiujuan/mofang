// Agent draft application operations: owner-scoped save/update and discard with revision CAS and idempotent replay.
import {
  agentDraftDiscardedSchema, agentDraftSchema, discardAgentDraftOperation, saveAgentDraftOperation,
  type CommandMetadata, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import type { LocalRole } from '../identity/identity-repo.js'
import { serializeDeliverySpec, toAgentDraft } from '../agents/agent-draft.js'
import { isBuiltinAgent } from '../agents/agent-policy.js'
import { operationCapabilities } from '../identity/capabilities.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'

export type AgentDraftDeps = ServiceDependencies

function saveRequestHash(input: OperationInput<typeof saveAgentDraftOperation>, hash: (value: string) => string) {
  return hash(JSON.stringify([
    input.draft_id ?? null, input.agent_id ?? null, input.name, input.responsibility, input.instructions,
    input.profile_version_id, input.model_policy_version_id, input.delivery_spec, input.expected_revision,
  ]))
}

function discardRequestHash(input: OperationInput<typeof discardAgentDraftOperation>, hash: (value: string) => string) {
  return hash(JSON.stringify([input.draft_id, input.expected_revision]))
}

function isUniqueConstraint(error: unknown) {
  if (typeof error !== 'object' || error === null) return false
  const code = 'code' in error && typeof error.code === 'string' ? error.code : ''
  return code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    (error instanceof Error && /UNIQUE constraint failed/.test(error.message))
}

export function createAgentDraftOperations(deps: AgentDraftDeps) {
  const { transaction, clock, newId, hash } = deps

  function ownedDraft(tx: LocalTransaction, actorId: string, draftId: string) {
    const draft = tx.agents.findDraft(draftId)
    if (!draft || draft.ownerId !== actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
    return draft
  }

  function writeDraft(
    tx: LocalTransaction, actorId: string, role: LocalRole,
    input: OperationInput<typeof saveAgentDraftOperation>,
    requestHash: string, metadata: CommandMetadata, now: number,
  ): OperationOutput<typeof saveAgentDraftOperation> {
    const previous = tx.requests.find(actorId, saveAgentDraftOperation.name, metadata.idempotency_key)
    if (previous) {
      if (previous.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
      return agentDraftSchema.parse(JSON.parse(previous.receiptJson))
    }
    const deliverySpecJson = serializeDeliverySpec(input.delivery_spec)
    let draftId: string

    if (input.draft_id !== undefined) {
      const draft = ownedDraft(tx, actorId, input.draft_id)
      if (input.agent_id !== undefined && input.agent_id !== draft.agentId) throw new PlatformError('RESOURCE_NOT_FOUND')
      if (isBuiltinAgent(draft.agentId)) throw new PlatformError('AGENT_READONLY')
      if (draft.revision !== input.expected_revision) throw new PlatformError('REVISION_CONFLICT')
      const updated = tx.agents.updateDraft({
        id: draft.id, expectedRevision: draft.revision,
        name: input.name, responsibility: input.responsibility, instructions: input.instructions,
        profileVersionId: input.profile_version_id, modelPolicyVersionId: input.model_policy_version_id,
        deliverySpecJson, updatedAt: now,
      })
      if (!updated) throw new PlatformError('REVISION_CONFLICT')
      draftId = draft.id
    } else if (input.agent_id !== undefined) {
      if (isBuiltinAgent(input.agent_id)) throw new PlatformError('AGENT_READONLY')
      const agent = tx.agents.findAgent(input.agent_id)
      if (!agent || agent.ownerId !== actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
      if (agent.revision !== input.expected_revision) throw new PlatformError('REVISION_CONFLICT')
      if (tx.agents.findDraftByAgent(agent.id)) throw new PlatformError('AGENT_DRAFT_CONFLICT')
      draftId = newId()
      tx.agents.insertDraft({
        id: draftId, agentId: agent.id, ownerId: actorId,
        name: input.name, responsibility: input.responsibility, instructions: input.instructions,
        profileVersionId: input.profile_version_id, modelPolicyVersionId: input.model_policy_version_id,
        deliverySpecJson, createdAt: now, updatedAt: now,
      })
    } else {
      if (input.expected_revision !== 0) throw new PlatformError('REVISION_CONFLICT')
      const agentId = newId()
      draftId = newId()
      tx.agents.insertAgent({ id: agentId, ownerId: actorId, createdAt: now })
      tx.agents.insertDraft({
        id: draftId, agentId, ownerId: actorId,
        name: input.name, responsibility: input.responsibility, instructions: input.instructions,
        profileVersionId: input.profile_version_id, modelPolicyVersionId: input.model_policy_version_id,
        deliverySpecJson, createdAt: now, updatedAt: now,
      })
    }

    const record = tx.agents.findDraft(draftId)
    if (!record) throw new Error('Saved agent draft missing')
    const draft = toAgentDraft(record)
    tx.requests.add({
      id: newId(), actorId, role,
      operation: saveAgentDraftOperation.name,
      idempotencyKey: metadata.idempotency_key, requestHash, resourceId: draftId,
      receiptJson: JSON.stringify(draft), acceptedAt: now,
    })
    return draft
  }

  return {
    saveDraft(
      session: LocalSession,
      raw: OperationInput<typeof saveAgentDraftOperation>,
      metadata: CommandMetadata,
    ): OperationOutput<typeof saveAgentDraftOperation> {
      const input = saveAgentDraftOperation.input.parse(raw)
      const requestHash = saveRequestHash(input, hash)
      for (let attempt = 0; ; attempt++) {
        try {
          return transaction(tx => {
            const actor = requireLocalActor(
              tx.identity.account(), session, operationCapabilities['agents.saveDraft'],
            )
            // The active role is recorded from the same transaction that accepted the operation.
            const now = clock()
            return writeDraft(tx, actor.actorId, actor.activeRole, input, requestHash, metadata, now)
          })
        } catch (error) {
          if (isUniqueConstraint(error) && attempt < 2) continue
          if (isUniqueConstraint(error)) throw new PlatformError('AGENT_DRAFT_CONFLICT')
          throw error
        }
      }
    },
    discardDraft(
      session: LocalSession,
      raw: OperationInput<typeof discardAgentDraftOperation>,
      metadata: CommandMetadata,
    ): OperationOutput<typeof discardAgentDraftOperation> {
      const input = discardAgentDraftOperation.input.parse(raw)
      const requestHash = discardRequestHash(input, hash)
      return transaction(tx => {
        const actor = requireLocalActor(
          tx.identity.account(), session, operationCapabilities['agents.discardDraft'],
        )
        const previous = tx.requests.find(actor.actorId, discardAgentDraftOperation.name, metadata.idempotency_key)
        if (previous) {
          if (previous.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
          return agentDraftDiscardedSchema.parse(JSON.parse(previous.receiptJson))
        }
        const draft = ownedDraft(tx, actor.actorId, input.draft_id)
        if (isBuiltinAgent(draft.agentId)) throw new PlatformError('AGENT_READONLY')
        if (draft.revision !== input.expected_revision) throw new PlatformError('REVISION_CONFLICT')
        if (!tx.agents.deleteDraft(draft.id, input.expected_revision)) throw new PlatformError('REVISION_CONFLICT')
        const now = clock()
        const result = agentDraftDiscardedSchema.parse({
          agent_id: draft.agentId, draft_id: draft.id, discarded: true,
        })
        tx.requests.add({
          id: newId(), actorId: actor.actorId, role: actor.activeRole, operation: discardAgentDraftOperation.name,
          idempotencyKey: metadata.idempotency_key, requestHash, resourceId: draft.id,
          receiptJson: JSON.stringify(result), acceptedAt: now,
        })
        return result
      })
    },
  }
}

export type AgentDraftOperations = ReturnType<typeof createAgentDraftOperations>
