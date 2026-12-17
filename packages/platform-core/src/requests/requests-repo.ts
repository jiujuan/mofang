import type { LocalRole } from '../identity/identity-repo.js'

export interface AcceptedRequest {
  id: string
  actorId: string
  role: LocalRole
  operation: string
  idempotencyKey: string
  requestHash: string
  resourceId: string
  receiptJson: string
  acceptedAt: number
}

export interface RequestsRepo {
  find(actorId: string, operation: string, idempotencyKey: string): AcceptedRequest | undefined
  add(request: AcceptedRequest): void
}
