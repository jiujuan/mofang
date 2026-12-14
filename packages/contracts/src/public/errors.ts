import { z } from 'zod/v4'
import { idSchema, textSchema } from '../shared/fields.js'

// Keep new codes readable by older clients. Actions are selected from a local allowlist.
export const apiErrorSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  phase: textSchema,
  message: textSchema,
  field_errors: z.array(z.object({ field: textSchema, code: textSchema })).optional(),
  next_action: textSchema.optional(),
  diagnostic_id: idSchema,
})

export type ApiError = z.output<typeof apiErrorSchema>
