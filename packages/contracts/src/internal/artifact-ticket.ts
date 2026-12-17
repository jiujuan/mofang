import { z } from 'zod/v4'
import { timestampSchema } from '../shared/fields.js'
import { artifactPreviewSchema, artifactReferenceSchema } from '../public/artifact-access.js'
import { apiErrorSchema } from '../public/errors.js'
import type { Operation } from '../public/operation.js'

export const issueArtifactTicketOperation = {
  name: 'artifacts.issueTicket', kind: 'command', idempotency: 'none',
  input: artifactReferenceSchema,
  output: z.strictObject({ ticket: z.string().min(1), expires_at: timestampSchema }),
  error: apiErrorSchema,
} as const satisfies Operation

// Downloads and copy read the raw UTF-8 text; previews carry the bounded, typed view.
const artifactContentSchema = artifactPreviewSchema.pick({ name: true, size_bytes: true, text: true })
export const desktopArtifactBodySchema = z.union([artifactPreviewSchema, artifactContentSchema])

const desktopArtifactRequest = artifactReferenceSchema.extend({
  action: z.enum(['preview', 'copy', 'save_as']),
  window_id: z.uuid(),
})

export const desktopIssueArtifactTicket = { ...issueArtifactTicketOperation, input: desktopArtifactRequest } as const

export const desktopConsumeArtifactTicket = {
  name: 'artifacts.consumeTicket', kind: 'query', idempotency: 'none',
  input: desktopArtifactRequest.extend({ ticket: z.uuid() }),
  output: desktopArtifactBodySchema,
  error: apiErrorSchema,
} as const satisfies Operation
