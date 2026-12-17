export interface Version {
  id: string
  digest: string
  versionNo: number
}

export interface PiRelease {
  id: string
  agentId: string
  versionNo: number
  name: string
  specJson: string
  deliverySpecJson: string
  digest: string
  publishedBy: string
  publishedAt: number
  profileId: string
  profileJson: string
  policyId: string
  policyJson: string
}

export type AgentReleaseRecord = PiRelease

export interface AgentRecord {
  id: string
  ownerId: string
  status: string
  currentVersionId: string | null
  revision: number
  createdAt: number
}

export interface CatalogVersionRecord extends Version {
  entryId: string
  kind: 'profile' | 'model' | 'tool' | 'skill'
  label: string
  versionNo: number
  specJson: string
  createdBy: string
  createdAt: number
  entryStatus: 'enabled' | 'disabled'
}

export interface AgentVersionRecord {
  id: string
  agentId: string
  versionNo: number
  name: string
  digest: string
  publishedBy: string
  publishedAt: number
}

export interface ActiveAgentRecord {
  agentId: string
  versionId: string
  name: string
}

export interface AgentsRepo {
  ensurePreset(id: string, ownerId: string, now: number): { published: Version | undefined }
  findAgent(agentId: string): AgentRecord | undefined
  insertAgent(data: { id: string; ownerId: string; createdAt: number }): void
  findCatalogVersion(versionId: string): CatalogVersionRecord | undefined
  latestCatalogVersion(entryId: string): Version | undefined
  addCatalogVersion(data: Version & {
    entryId: string; kind: 'profile' | 'model'; label: string; specJson: string; createdBy: string; createdAt: number
  }): void
  latestAgentVersion(agentId: string): Version | undefined
  publish(data: Version & {
    agentId: string; name: string; specJson: string; deliverySpecJson: string
    publishedBy: string; publishedAt: number; profileId: string; policyId: string
    toolBindings?: readonly { toolId: string; catalogVersionId: string }[]
  }): void
  findRelease(agentId: string, ownerId: string, pinnedVersionId?: string): AgentReleaseRecord | undefined
  findAgentVersion(agentId: string, versionId: string): AgentVersionRecord | undefined
  listAgentVersions(agentId: string, beforeVersionNo: number | undefined, limit: number): AgentVersionRecord[]
  listActiveAgents(ownerId: string, after: AgentRecord | undefined, limit: number): ActiveAgentRecord[]
}
