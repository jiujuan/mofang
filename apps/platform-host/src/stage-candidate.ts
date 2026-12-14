import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const maxCandidateBytes = 1024 * 1024
const executionKey = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

export function stageCandidate(root: string, executionId: string, text: string, digest: string) {
  const body = Buffer.from(text, 'utf8')
  if (!executionKey.test(executionId) || !/^[a-f0-9]{64}$/.test(digest) || body.length > maxCandidateBytes) {
    throw new Error('Invalid candidate')
  }
  const dir = join(root, 'candidates')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (lstatSync(dir).isSymbolicLink()) throw new Error('Invalid candidate directory')
  const destination = join(dir, executionId + '-' + digest + '.candidate')
  const existing = lstatSync(destination, { throwIfNoEntry: false })
  if (existing) {
    if (!existing.isFile() || existing.size !== body.length ||
      createHash('sha256').update(readFileSync(destination)).digest('hex') !== digest) throw new Error('Invalid candidate file')
    return
  }
  const temporary = join(dir, randomUUID() + '.partial')
  try {
    const handle = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(handle, body)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
}
