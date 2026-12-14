import { z } from 'zod/v4'
import { idSchema } from '../shared/fields.js'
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

export const commandMetadataSchema = z.strictObject({
  request_id: idSchema,
  idempotency_key: idSchema,
})
export type CommandMetadata = z.output<typeof commandMetadataSchema>

export function commandRequestSchema<const Name extends string, Input extends z.ZodType>(
  operation: Pick<Operation, 'name' | 'input' | 'idempotency'> &
    { name: Name; input: Input; idempotency: 'required' },
) {
  const { name, input } = operation
  return commandMetadataSchema.extend({
    schema_version: z.literal(1),
    operation: z.literal(name),
    input,
  })
}

export function operationResponseSchema<Output extends z.ZodType>(
  { output, error }: { output: Output; error: Operation['error'] },
) {
  const correlation = { request_id: idSchema, trace_id: idSchema }
  return z.discriminatedUnion('ok', [
    z.strictObject({ ...correlation, ok: z.literal(true), data: output }),
    z.strictObject({ ...correlation, ok: z.literal(false), error }),
  ])
}
