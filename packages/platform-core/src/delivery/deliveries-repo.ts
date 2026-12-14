import type { DeliveryList } from '@mofang/contracts/public'
import type { TaskRecord } from '../tasks/task-repo.js'

export interface ResultSource {
  executionId: string
  sha256: string
  sourceEventId: string
}

export interface ResultAttempt extends ResultSource {
  id: string
  taskId: string
  itemId: string
  createdAt: number
}

export interface RegisteredResult extends ResultSource {
  id: string
  workspaceId: string
  sizeBytes: number
  objectRef: string
  availability: string
  expiresAt: number | null
}

export type ResultFailure = {
  status: 'missing' | 'invalid' | 'transfer_failed'
  reason: string
}

export const resultName = 'result.md'
export interface DeliveriesRepo {
  items(row: TaskRecord): DeliveryList['items']
  source(row: TaskRecord): ResultSource | undefined
  attempt(executionId: string): ResultAttempt | undefined
  begin(attempt: ResultAttempt): void
  verify(attempt: ResultAttempt, artifact: { id: string; sizeBytes: number; now: number }): void
  fail(attempt: ResultAttempt, failure: ResultFailure, now: number): void
  failUnstaged(taskId: string, failure: ResultFailure): void
  findOwned(actorId: string, artifactId: string): RegisteredResult | undefined
  markUnavailable(artifactId: string): void
}
