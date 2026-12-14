import { z } from 'zod/v4'
import { idSchema } from '../shared/fields.js'

export const pageLimitSchema = z.int().min(1).max(100)
export const pageInputFields = { cursor: idSchema.optional(), limit: pageLimitSchema.optional() }

export function pageSchema<Item extends z.ZodType>(item: Item) {
  return z.object({ items: z.array(item), next_cursor: idSchema.nullable() })
}
