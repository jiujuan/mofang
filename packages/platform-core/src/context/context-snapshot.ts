import {
  taskContextLimits, taskContextSpecSchema, taskContextSpecV2Schema,
  TASK_CONTEXT_SCHEMA_VERSION, type TaskContextSpec, type TaskContextSpecV2,
} from '@mofang/contracts/internal'
import { PlatformError } from '../application/platform-error.js'

export const CONTEXT_SCHEMA_VERSION = TASK_CONTEXT_SCHEMA_VERSION

// Limits are explicit: over-limit assembly rejects the turn instead of silently truncating (C04).
export const CONTEXT_LIMITS = {
  historyMessages: taskContextLimits.historyMessages,
  inputRefs: taskContextLimits.inputRefs,
  artifactRefs: taskContextLimits.artifactRefs,
  messageBytes: 256 * 1024,
  snapshotBytes: 64 * 1024,
} as const

export interface ContextSnapshot {
  schemaVersion: 2
  contentJson: string
  digest: string
}

export function utf8Bytes(text: string): number {
  let bytes = 0
  for (const character of text) {
    const code = character.codePointAt(0)!
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4
  }
  return bytes
}

export function createContextSnapshot(spec: TaskContextSpecV2, hash: (content: string) => string): ContextSnapshot {
  const parsed = taskContextSpecV2Schema.parse(spec)
  const contentJson = JSON.stringify(parsed)
  if (utf8Bytes(contentJson) > CONTEXT_LIMITS.snapshotBytes) throw new PlatformError('CONTEXT_LIMIT_EXCEEDED')
  return { schemaVersion: CONTEXT_SCHEMA_VERSION, contentJson, digest: hash(contentJson) }
}

export function parseContextSnapshot(record: {
  schemaVersion: number
  contentJson: string
  digest?: string
}, hash?: (content: string) => string): TaskContextSpec {
  if (record.schemaVersion !== 1 && record.schemaVersion !== 2) throw new PlatformError('INTERNAL_ERROR')
  if (hash && record.digest !== undefined && hash(record.contentJson) !== record.digest) {
    throw new PlatformError('INTERNAL_ERROR')
  }
  let raw: unknown
  try {
    raw = JSON.parse(record.contentJson)
  } catch {
    throw new PlatformError('INTERNAL_ERROR')
  }
  const parsed = taskContextSpecSchema.safeParse(raw)
  if (!parsed.success) throw new PlatformError('INTERNAL_ERROR')
  const parsedVersion = 'schema_version' in parsed.data ? parsed.data.schema_version : 1
  if (parsedVersion !== record.schemaVersion) throw new PlatformError('INTERNAL_ERROR')
  return parsed.data
}

export function parseContextSpecJson(contentJson: string): TaskContextSpec {
  let raw: unknown
  try {
    raw = JSON.parse(contentJson)
  } catch {
    throw new PlatformError('INTERNAL_ERROR')
  }
  const parsed = taskContextSpecSchema.safeParse(raw)
  if (!parsed.success) throw new PlatformError('INTERNAL_ERROR')
  return parsed.data
}
