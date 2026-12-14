import type { z } from 'zod/v4'
import type { apiErrorSchema } from './errors.js'

/** One request and one result. Streams and file transfers have separate lifecycles. */
export type Operation = {
  readonly name: string
  readonly input: z.ZodType
  readonly output: z.ZodType
  readonly error: typeof apiErrorSchema
} & (
  | { readonly kind: 'query'; readonly idempotency: 'none' }
  | { readonly kind: 'command'; readonly idempotency: 'required' | 'none' }
)

export type OperationInput<T extends Operation> = z.input<T['input']>
export type OperationOutput<T extends Operation> = z.output<T['output']>
