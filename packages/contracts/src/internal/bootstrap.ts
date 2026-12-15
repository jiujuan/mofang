import { z } from 'zod/v4'
import { idSchema } from '../shared/fields.js'

export const attachPort = z.strictObject({
  kind: z.literal('attach'), version: z.literal(1), generation: z.uuid(),
})
export const workerHello = attachPort.extend({ kind: z.literal('worker.hello') })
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
])

type ProofFields = Omit<z.infer<typeof localProofRequest>['proof'], 'signature'>

export function localProofPayload(id: string, proof: ProofFields) {
  return JSON.stringify(['mofang.desktop.local.v1', id, proof.instanceId, proof.credentialRef, proof.publicKey, proof.pending])
}

// Host→Main hint emitted after a session event commits. It carries no content; the renderer
// still reads frames through the authorized sessions.events operation.
export const hostSessionEvent = z.strictObject({
  kind: z.literal('host.session_changed'),
  version: z.literal(1),
  session_id: idSchema,
})

export type HostMessage = z.infer<typeof hostMessage>
export type HostSessionEvent = z.infer<typeof hostSessionEvent>
