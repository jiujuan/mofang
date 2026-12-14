import { z } from 'zod/v4'
import { platformStatusSchema } from '../public/platform.js'

export const attachPort = z.strictObject({
  kind: z.literal('attach'), version: z.literal(1), generation: z.uuid(),
})
export const workerHello = attachPort.extend({ kind: z.literal('worker.hello') })
export const statusRequest = z.strictObject({ kind: z.literal('status.get'), id: z.uuid() })
const localHandshake = z.strictObject({ version: z.literal(1), id: z.uuid() })
const credentialIdentity = z.strictObject({ instanceId: z.uuid(), credentialRef: z.uuid(), pending: z.boolean() })
export const localCredentialRecord = credentialIdentity.extend({ version: z.literal(1), privateKey: z.base64().length(64) })
export const localProofRequest = localHandshake.extend({
  kind: z.literal('local.prove'), proof: credentialIdentity.extend({
    publicKey: z.base64().length(60), signature: z.base64().length(88),
  }),
})
export const shutdownHost = z.strictObject({ kind: z.literal('platform.shutdown'), version: z.literal(1) })
export const hostMessage = z.discriminatedUnion('kind', [
  localHandshake.extend({
    kind: z.literal('local.challenge'),
    installation: z.strictObject({ instanceId: z.uuid(), bound: z.boolean() }).nullable(),
  }),
  localHandshake.extend({ kind: z.literal('local.verified'), accepted: z.boolean() }),
  z.strictObject({ kind: z.literal('platform.status'), id: z.uuid(), status: platformStatusSchema }),
  z.strictObject({ kind: z.literal('platform.status.error'), id: z.uuid() }),
])

type ProofFields = Omit<z.infer<typeof localProofRequest>['proof'], 'signature'>

export function localProofPayload(id: string, proof: ProofFields) {
  return JSON.stringify(['mofang.desktop.local.v1', id, proof.instanceId, proof.credentialRef, proof.publicKey, proof.pending])
}

export type HostMessage = z.infer<typeof hostMessage>
