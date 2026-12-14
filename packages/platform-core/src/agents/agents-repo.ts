interface Version {
  id: string
  digest: string
  versionNo: number
}

export interface PiRelease {
  id: string
  name: string
  deliverySpecJson: string
  profileId: string
  profileJson: string
  policyId: string
  policyJson: string
}

export interface AgentsRepo {
  ensurePreset(id: string, ownerId: string, now: number): { published: Version | undefined }
  latestCatalogVersion(entryId: string): Version | undefined
  addCatalogVersion(data: Version & {
    entryId: string; kind: 'profile' | 'model'; label: string; specJson: string; createdBy: string; createdAt: number
  }): void
  publish(data: Version & {
    agentId: string; name: string; specJson: string; deliverySpecJson: string
    publishedBy: string; publishedAt: number; profileId: string; policyId: string
  }): void
  findRelease(agentId: string, ownerId: string, pinnedVersionId?: string): PiRelease | undefined
}
