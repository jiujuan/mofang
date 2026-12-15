import {
  agentReleaseSchema, getAgentOperation, listAgentVersionsOperation, publishAgentOperation,
  type AgentRelease, type AgentVersionSummary, type CommandMetadata, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import { parseStoredRelease, toDeliveryItems, validatePublishConfig } from '../agents/agent-release.js'
import type { AgentReleaseRecord } from '../agents/agents-repo.js'
import { modelLabel, providerLabel } from '../agents/model-labels.js'
import type { LocalTransaction, RunTransaction } from '../dependencies.js'
import { authorizeLocalSession, type LocalSession } from '../identity/local-identity.js'
import { PlatformError } from './platform-error.js'

export interface AgentReleaseDeps {
  transaction: RunTransaction
  clock(): number
  newId(): string
  hash(content: string): string
}

function memberActor(tx: LocalTransaction, session: LocalSession) {
  const actor = authorizeLocalSession(tx.identity.account(), session)
  if (!actor) throw new PlatformError('SESSION_EXPIRED')
  return actor
}

function adminActor(tx: LocalTransaction, session: LocalSession) {
  const actor = memberActor(tx, session)
  if (!authorizeLocalSession(tx.identity.account(), session, 'Admin')) throw new PlatformError('ACCESS_DENIED')
  return actor
}

function toRelease(record: AgentReleaseRecord): AgentRelease {
  const { profile, modelPolicy, deliveries } = parseStoredRelease(record)
  return agentReleaseSchema.parse({
    agent_id: record.agentId,
    agent_version_id: record.id,
    version_no: record.versionNo,
    label: record.name,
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

export function createAgentReleaseOperations(deps: AgentReleaseDeps) {
  const { transaction, clock, newId, hash } = deps

  return {
    publishAgent(
      session: LocalSession,
      raw: OperationInput<typeof publishAgentOperation>,
      metadata: CommandMetadata,
    ): OperationOutput<typeof publishAgentOperation> {
      const input = publishAgentOperation.input.parse(raw)
      const requestHash = hash(JSON.stringify([
        input.agent_id, input.name, input.profile_version_id, input.model_policy_version_id, input.delivery_spec,
      ]))
      for (let attempt = 0; ; attempt++) {
        try {
          return transaction(tx => {
            const actor = adminActor(tx, session)
            const previous = tx.requests.find(actor.actorId, publishAgentOperation.name, metadata.idempotency_key)
            if (previous) {
              if (previous.requestHash !== requestHash) throw new PlatformError('KEY_CONFLICT')
              return agentReleaseSchema.parse(JSON.parse(previous.receiptJson))
            }
            const validated = validatePublishConfig(tx, input)
            const existing = tx.agents.findAgent(input.agent_id)
            if (existing && existing.ownerId !== actor.actorId) throw new PlatformError('ACCESS_DENIED')
            const now = clock()
            if (!existing) tx.agents.insertAgent({ id: input.agent_id, ownerId: actor.actorId, createdAt: now })
            const latest = tx.agents.latestAgentVersion(input.agent_id)
            const versionNo = (latest?.versionNo ?? 0) + 1
            const versionId = newId()
            const digest = hash(JSON.stringify([
              input.agent_id, input.name, validated.specJson, validated.deliverySpecJson,
              validated.profileId, validated.policyId,
            ]))
            tx.agents.publish({
              id: versionId, agentId: input.agent_id, versionNo, name: input.name,
              specJson: validated.specJson, deliverySpecJson: validated.deliverySpecJson, digest,
              publishedBy: actor.actorId, publishedAt: now,
              profileId: validated.profileId, policyId: validated.policyId,
            })
            const record = tx.agents.findRelease(input.agent_id, actor.actorId, versionId)
            if (!record) throw new Error('Published release missing')
            const release = toRelease(record)
            tx.requests.add({
              id: newId(), actorId: actor.actorId, operation: publishAgentOperation.name,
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
        const record = tx.agents.findRelease(input.agent_id, actor.actorId, input.agent_version_id)
        if (!record) throw new PlatformError('RESOURCE_NOT_FOUND')
        return toRelease(record)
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
