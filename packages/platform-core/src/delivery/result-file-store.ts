// Result file store port: immutable object verification, publishing and candidate cleanup.
// Storage implementations return typed failures as data; they never import platform-core values.
import type { RegisteredResult, ResultFailure, ResultSource } from './deliveries-repo.js'

export interface ResultFileSource extends ResultSource {
  objectRef: string
}

export type ResultPublishOutcome =
  | { ok: true; sizeBytes: number }
  | { ok: false; failure: ResultFailure }

export interface ResultFileStore {
  verify(source: ResultFileSource): void
  publish(source: ResultFileSource): ResultPublishOutcome
  read(result: RegisteredResult): string
  discard(source: ResultSource): void
}
