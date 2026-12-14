import { z } from 'zod/v4'
import { platformStatusSchema } from '../public/platform.js'

export const attachPort = z.strictObject({
  kind: z.literal('attach'), version: z.literal(1), generation: z.uuid(),
})
export const workerHello = attachPort.extend({ kind: z.literal('worker.hello') })
export const statusRequest = z.strictObject({ kind: z.literal('status.get'), id: z.uuid() })
export const hostMessage = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('platform.ready') }),
  z.strictObject({ kind: z.literal('platform.status'), id: z.uuid(), status: platformStatusSchema }),
])
