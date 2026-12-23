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
  responsibility: string
  instructions: string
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
  disabledAt: number | null
}

export interface AgentDraftRecord {
  id: string
  agentId: string
  ownerId: string
  name: string
  responsibility: string
  instructions: string
  profileVersionId: string | null
  modelPolicyVersionId: string | null
  deliverySpecJson: string
  revision: number
  createdAt: number
  updatedAt: number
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

export interface AgentsRepo {
  ensurePreset(id: string, ownerId: string, now: number): { published: Version | undefined }
  findAgent(agentId: string): AgentRecord | undefined
  insertAgent(data: { id: string; ownerId: string; createdAt: number }): void
  findDraft(draftId: string): AgentDraftRecord | undefined
  findDraftByAgent(agentId: string): AgentDraftRecord | undefined
  insertDraft(data: {
    id: string; agentId: string; ownerId: string; name: string; responsibility: string; instructions: string
    profileVersionId: string | null; modelPolicyVersionId: string | null; deliverySpecJson: string
    createdAt: number; updatedAt: number
  }): void
  updateDraft(data: {
    id: string; expectedRevision: number; name: string; responsibility: string; instructions: string
    profileVersionId: string | null; modelPolicyVersionId: string | null; deliverySpecJson: string; updatedAt: number
  }): boolean
  deleteDraft(id: string, expectedRevision?: number): boolean
  disableAgent(data: { agentId: string; ownerId: string; expectedRevision: number; disabledAt: number }): boolean
  enableAgent(data: { agentId: string; ownerId: string; expectedRevision: number }): boolean
  findCatalogVersion(versionId: string): CatalogVersionRecord | undefined
  listCatalogVersions(kind: 'profile' | 'model'): CatalogVersionRecord[]
  latestCatalogVersion(entryId: string): Version | undefined
  addCatalogVersion(data: Version & {
    entryId: string; kind: 'profile' | 'model'; label: string; specJson: string; createdBy: string; createdAt: number
  }): void
  latestAgentVersion(agentId: string): Version | undefined
  publish(data: Version & {
    agentId: string; name: string; responsibility?: string; instructions?: string
    specJson: string; deliverySpecJson: string
    publishedBy: string; publishedAt: number; profileId: string; policyId: string
    toolBindings?: readonly { toolId: string; catalogVersionId: string }[]
  }): void
  findRelease(agentId: string, ownerId: string, pinnedVersionId?: string): AgentReleaseRecord | undefined
  findAgentVersion(agentId: string, versionId: string): AgentVersionRecord | undefined
  listAgentVersions(agentId: string, beforeVersionNo: number | undefined, limit: number): AgentVersionRecord[]
  listOwnedAgents(ownerId: string, after: AgentRecord | undefined, limit: number, status?: 'draft' | 'active' | 'disabled'): AgentRecord[]
}
