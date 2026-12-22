// Agent publication and read operations: immutable releases, draft publishing, detail and version history.
import {
  agentDetailSchema, agentReleaseSchema, getAgentOperation, listAgentVersionsOperation, publishAgentOperation,
  type AgentRelease, type AgentVersionSummary, type CommandMetadata, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import { draftContentOf, toAgentDraft } from '../agents/agent-draft.js'
import { validateDraftForPublish, validatePublishConfig, parseStoredRelease, toDeliveryItems } from '../agents/agent-release.js'
import type { AgentReleaseRecord } from '../agents/agents-repo.js'
import { isBuiltinAgent } from '../agents/agent-policy.js'
import { modelLabel, providerLabel } from '../agents/model-labels.js'
import type { LocalTransaction, ServiceDependencies } from '../dependencies.js'
import { requireLocalActor, type LocalSession } from '../identity/local-identity.js'
import { operationCapabilities } from '../identity/capabilities.js'
import { PlatformError } from '../kernel/errors.js'

export type AgentReleaseDeps = ServiceDependencies

function memberActor(tx: LocalTransaction, session: LocalSession) {
  return requireLocalActor(tx.identity.account(), session, operationCapabilities['agents.get'])
}

function publishActor(tx: LocalTransaction, session: LocalSession) {
  return requireLocalActor(tx.identity.account(), session, operationCapabilities['agents.publish'])
}

function toRelease(record: AgentReleaseRecord): AgentRelease {
  const { profile, modelPolicy, deliveries } = parseStoredRelease(record)
  return agentReleaseSchema.parse({
    agent_id: record.agentId,
    agent_version_id: record.id,
    version_no: record.versionNo,
    label: record.name,
    responsibility: record.responsibility,
    instructions: record.instructions,
    runtime: profile.runtime,
    profile: {
      profile_version_id: record.profileId,
      schema_version: profile.schema_version,
      runtime: profile.runtime,
      gateway: profile.gateway,
      supports_interrupt: profile.supports_interrupt,
      approval_mode: profile.approval_mode,
      allowed_tools: [...profile.allowed_tools],
      network: profile.network,
      execution_timeout_ms: profile.execution_timeout_ms,
    },
    model_policy: {
      model_policy_version_id: record.policyId,
      default_binding_id: modelPolicy.default_binding_id,
      candidates: modelPolicy.candidates.map(candidate => ({
        id: candidate.id,
        selection: {
          provider: candidate.provider, provider_label: providerLabel(candidate.provider),
          model: candidate.model, model_label: modelLabel(candidate.model), route: candidate.route,
        },
      })),
    },
    delivery_spec: toDeliveryItems(deliveries),
    published_by: record.publishedBy,
    published_at: new Date(record.publishedAt).toISOString(),
    digest: record.digest,
  })
}

function isUniqueConstraint(error: unknown) {
  if (typeof error !== 'object' || error === null) return false
  const code = 'code' in error && typeof error.code === 'string' ? error.code : ''
  return code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    (error instanceof Error && /UNIQUE constraint failed/.test(error.message))
}

function requestHashOf(input: OperationInput<typeof publishAgentOperation>, hash: (value: string) => string) {
  if (input.draft_id !== undefined) {
    return hash(JSON.stringify(['draft', input.draft_id, input.expected_revision]))
  }
  return hash(JSON.stringify([
    'direct', input.agent_id, input.name, input.responsibility ?? null, input.instructions ?? null,
    input.profile_version_id, input.model_policy_version_id, input.delivery_spec, input.expected_revision ?? null,
  ]))
}

function versionDigest(
  agentId: string,
  validated: ReturnType<typeof validatePublishConfig>,
  hash: (value: string) => string,
) {
  return hash(JSON.stringify([
    agentId, validated.name, validated.responsibility, validated.instructions, validated.specJson,
    validated.deliverySpecJson, validated.profileId, validated.policyId, validated.toolBindings,
  ]))
}

export function createAgentReleaseOperations(deps: AgentReleaseDeps) {
  const { transaction, clock, newId, hash } = deps

  return {
    publishAgent(
      session: LocalSession,
      raw: OperationInput<typeof publishAgentOperation>,
      metadata: CommandMetadata,
    ): OperationOutput<typeof publishAgentOperation> {
      const input = publishAgentOperation.input.parse(raw)
      const requestHash = requestHashOf(input, hash)
      for (let attempt = 0; ; attempt++) {
        try {
          return transaction(tx => {
            const actor = publishActor(tx, session)
            const previous = tx.requests.find(actor.actorId, publishAgentOperation.name, metadata.idempotency_key)
            if (previous) {
              if (previous.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
              return agentReleaseSchema.parse(JSON.parse(previous.receiptJson))
            }

            const now = clock()
            let agentId: string
            let validated: ReturnType<typeof validatePublishConfig>
            if (input.draft_id !== undefined) {
              const draft = tx.agents.findDraft(input.draft_id)
              if (!draft || draft.ownerId !== actor.actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
              if (isBuiltinAgent(draft.agentId)) throw new PlatformError('AGENT_READONLY')
              if (draft.revision !== input.expected_revision) throw new PlatformError('REVISION_CONFLICT')
              const agent = tx.agents.findAgent(draft.agentId)
              if (!agent || agent.ownerId !== actor.actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
              agentId = agent.id
              validated = validateDraftForPublish(tx, draftContentOf(draft))
              const latest = tx.agents.latestAgentVersion(agentId)
              const versionId = newId()
              tx.agents.publish({
                id: versionId, agentId, versionNo: (latest?.versionNo ?? 0) + 1, name: validated.name,
                responsibility: validated.responsibility, instructions: validated.instructions,
                specJson: validated.specJson, deliverySpecJson: validated.deliverySpecJson,
                digest: versionDigest(agentId, validated, hash), publishedBy: actor.actorId, publishedAt: now,
                profileId: validated.profileId, policyId: validated.policyId, toolBindings: validated.toolBindings,
              })
              if (!tx.agents.deleteDraft(draft.id, input.expected_revision)) throw new PlatformError('REVISION_CONFLICT')
              const record = tx.agents.findRelease(agentId, actor.actorId, versionId)
              if (!record) throw new Error('Published release missing')
              const release = toRelease(record)
              tx.requests.add({
                id: newId(), actorId: actor.actorId, role: actor.activeRole, operation: publishAgentOperation.name,
                idempotencyKey: metadata.idempotency_key, requestHash, resourceId: versionId,
                acceptedAt: now, receiptJson: JSON.stringify(release),
              })
              return release
            }

            if (isBuiltinAgent(input.agent_id ?? '')) throw new PlatformError('AGENT_READONLY')
            agentId = input.agent_id ?? ''
            if (input.expected_revision !== undefined) {
              const observed = tx.agents.findAgent(agentId)
              if (observed && observed.ownerId === actor.actorId && observed.revision !== input.expected_revision) {
                throw new PlatformError('REVISION_CONFLICT')
              }
            }
            validated = validatePublishConfig(tx, {
              agent_id: agentId, name: input.name ?? '',
              responsibility: input.responsibility, instructions: input.instructions,
              profile_version_id: input.profile_version_id ?? '',
              model_policy_version_id: input.model_policy_version_id ?? '',
              delivery_spec: input.delivery_spec ?? [],
            })
            const existing = tx.agents.findAgent(agentId)
            if (existing && existing.ownerId !== actor.actorId) throw new PlatformError('ACCESS_DENIED')
            if (!existing) tx.agents.insertAgent({ id: agentId, ownerId: actor.actorId, createdAt: now })
            const latest = tx.agents.latestAgentVersion(agentId)
            const versionNo = (latest?.versionNo ?? 0) + 1
            const versionId = newId()
            tx.agents.publish({
              id: versionId, agentId, versionNo, name: validated.name,
              responsibility: validated.responsibility, instructions: validated.instructions,
              specJson: validated.specJson, deliverySpecJson: validated.deliverySpecJson,
              digest: versionDigest(agentId, validated, hash), publishedBy: actor.actorId, publishedAt: now,
              profileId: validated.profileId, policyId: validated.policyId, toolBindings: validated.toolBindings,
            })
            const record = tx.agents.findRelease(agentId, actor.actorId, versionId)
            if (!record) throw new Error('Published release missing')
            const release = toRelease(record)
            tx.requests.add({
              id: newId(), actorId: actor.actorId, role: actor.activeRole, operation: publishAgentOperation.name,
              idempotencyKey: metadata.idempotency_key, requestHash, resourceId: versionId,
              acceptedAt: now, receiptJson: JSON.stringify(release),
            })
            return release
          })
        } catch (error) {
          if (isUniqueConstraint(error) && attempt < 2) continue
          if (isUniqueConstraint(error)) throw new PlatformError('AGENT_RELEASE_CONFLICT')
          throw error
        }
      }
    },
    getAgent(session: LocalSession, raw: OperationInput<typeof getAgentOperation>): OperationOutput<typeof getAgentOperation> {
      const input = getAgentOperation.input.parse(raw)
      return transaction(tx => {
        const actor = memberActor(tx, session)
        const agent = tx.agents.findAgent(input.agent_id)
        if (!agent || agent.ownerId !== actor.actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
        const currentRecord = agent.currentVersionId === null
          ? undefined
          : tx.agents.findRelease(agent.id, actor.actorId, agent.currentVersionId)
        const currentVersion = currentRecord ? toRelease(currentRecord) : null
        let requestedVersion: AgentRelease | undefined
        if (input.agent_version_id !== undefined) {
          const record = tx.agents.findRelease(agent.id, actor.actorId, input.agent_version_id)
          if (!record) throw new PlatformError('RESOURCE_NOT_FOUND')
          requestedVersion = toRelease(record)
        }
        const draftRecord = tx.agents.findDraftByAgent(agent.id)
        const draft = draftRecord && draftRecord.ownerId === actor.actorId ? toAgentDraft(draftRecord) : null
        const label = currentVersion?.label ?? draft?.name ?? ''
        if (agent.status === 'archived') throw new PlatformError('RESOURCE_NOT_FOUND')
        const status = agent.status as 'draft' | 'active' | 'disabled'
        return agentDetailSchema.parse({
          agent_id: agent.id, label, status, builtin: isBuiltinAgent(agent.id), revision: agent.revision,
          current_version: currentVersion,
          ...(requestedVersion === undefined ? {} : { requested_version: requestedVersion }),
          draft,
          disabled_at: agent.disabledAt === null ? null : new Date(agent.disabledAt).toISOString(),
        })
      })
    },
    listAgentVersions(
      session: LocalSession,
      raw: OperationInput<typeof listAgentVersionsOperation>,
    ): OperationOutput<typeof listAgentVersionsOperation> {
      const input = listAgentVersionsOperation.input.parse(raw)
      return transaction(tx => {
        const actor = memberActor(tx, session)
        const agent = tx.agents.findAgent(input.agent_id)
        if (!agent || agent.ownerId !== actor.actorId) throw new PlatformError('RESOURCE_NOT_FOUND')
        let beforeVersionNo: number | undefined
        if (input.cursor) {
          const cursor = tx.agents.findAgentVersion(input.agent_id, input.cursor)
          if (!cursor) throw new PlatformError('INVALID_CURSOR')
          beforeVersionNo = cursor.versionNo
        }
        const limit = input.limit ?? 30
        const rows = tx.agents.listAgentVersions(input.agent_id, beforeVersionNo, limit + 1)
        const page = rows.slice(0, limit)
        const items: AgentVersionSummary[] = page.map(row => ({
          agent_id: row.agentId,
          agent_version_id: row.id,
          version_no: row.versionNo,
          label: row.name,
          digest: row.digest,
          current: row.id === agent.currentVersionId,
          published_by: row.publishedBy,
          published_at: new Date(row.publishedAt).toISOString(),
        }))
        return { items, next_cursor: rows.length > limit ? items.at(-1)!.agent_version_id : null }
      })
    },
  }
}

export type AgentReleaseOperations = ReturnType<typeof createAgentReleaseOperations>
