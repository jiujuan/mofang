// Review repository contract: append-only human reviews and execution evidence resolution.
export interface ReviewRecord {
  id: string
  executionId: string
  reviewerId: string
  expectedRevision: number
  evidenceJson: string
  conclusion: string
  reason: string
  createdAt: number
}

export type ExecutionEvidenceType = 'command' | 'receipt' | 'event' | 'lease' | 'review'

export interface ExecutionEvidenceMatch {
  id: string
  kind: ExecutionEvidenceType
}

export interface ReviewsRepo {
  add(review: ReviewRecord): void
  evidence(executionId: string, ids: readonly string[]): ExecutionEvidenceMatch[]
}
