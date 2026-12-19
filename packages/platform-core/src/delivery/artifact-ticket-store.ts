// Artifact ticket store port: bounded in-memory store with expiry pruning.
export interface ArtifactTicketRecord {
  expiresAt: number
}

export interface ArtifactTicketStore<Record extends ArtifactTicketRecord = ArtifactTicketRecord> {
  prune(now: number): void
  size(): number
  get(ticket: string): Record | undefined
  set(ticket: string, record: Record): void
  delete(ticket: string): void
}
