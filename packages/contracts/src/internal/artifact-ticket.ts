import { z } from 'zod/v4'
import { timestampSchema } from '../shared/fields.js'
import { artifactReferenceSchema } from '../public/artifact-access.js'
import { apiErrorSchema } from '../public/errors.js'
import type { Operation } from '../public/operation.js'

export const issueArtifactTicketOperation = {
  name: 'artifacts.issueTicket', kind: 'command', idempotency: 'none',
  input: artifactReferenceSchema,
  output: z.strictObject({ ticket: z.string().min(1), expires_at: timestampSchema }),
  error: apiErrorSchema,
} as const satisfies Operation
