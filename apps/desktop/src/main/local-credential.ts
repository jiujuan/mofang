import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { open, readFile, rename, rm } from 'node:fs/promises'
import { localCredentialRecord, localProofPayload, localProofRequest } from '@mofang/contracts/internal'
import type { HostMessage } from '@mofang/contracts/internal'

interface CredentialProtection {
  available(): Promise<boolean>
  encrypt(plaintext: string): Promise<Buffer>
  decrypt(ciphertext: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

export class LocalCredentialError extends Error {}

async function saveCredential(filename: string, ciphertext: Buffer) {
  const temporary = filename + '.' + randomUUID() + '.tmp'
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(ciphertext)
      await file.sync()
    } finally {
      await file.close()
    }
    // Only the Main process holding the profile's single-instance lock writes here.
    await rename(temporary, filename)
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function answerLocalChallenge(
  filename: string, challenge: Extract<HostMessage, { kind: 'local.challenge' }>, protection: CredentialProtection,
) {
  const installation = challenge.installation
  if (!installation) throw new LocalCredentialError('Local account requires recovery')
  if (!await protection.available()) throw new LocalCredentialError('System credential protection is unavailable')

  const ciphertext = await readFile(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  let record: ReturnType<typeof localCredentialRecord.parse>
  let shouldReEncrypt = false
  if (ciphertext) {
    const decrypted = await protection.decrypt(ciphertext)
    record = localCredentialRecord.parse(JSON.parse(decrypted.result))
    shouldReEncrypt = decrypted.shouldReEncrypt
    if (record.instanceId !== installation.instanceId || (!installation.bound && !record.pending)) {
      throw new LocalCredentialError('Local credential does not match the installation')
    }
  } else {
    if (installation.bound) throw new LocalCredentialError('Local credential is missing')
    const { privateKey } = generateKeyPairSync('ed25519')
    record = {
      version: 1, instanceId: installation.instanceId, credentialRef: randomUUID(), pending: true,
      privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    }
    await saveCredential(filename, await protection.encrypt(JSON.stringify(record)))
  }

  const key = createPrivateKey({ key: Buffer.from(record.privateKey, 'base64'), format: 'der', type: 'pkcs8' })
  if (key.asymmetricKeyType !== 'ed25519') throw new LocalCredentialError('Invalid local credential')
  const proofFields = {
    instanceId: record.instanceId, credentialRef: record.credentialRef, pending: record.pending,
    publicKey: createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64'),
  }
  const signature = sign(null, Buffer.from(localProofPayload(challenge.id, proofFields)), key).toString('base64')
  return {
    request: localProofRequest.parse({ kind: 'local.prove', version: 1, id: challenge.id, proof: { ...proofFields, signature } }),
    async confirm() {
      if (record.pending || shouldReEncrypt) {
        const confirmed = { ...record, pending: false }
        await saveCredential(filename, await protection.encrypt(JSON.stringify(confirmed)))
      }
    },
  }
}
