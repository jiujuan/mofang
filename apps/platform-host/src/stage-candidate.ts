import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

const maxResultBytes = 1024 * 1024
const executionKey = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

export function checkResultKey(executionId: string, digest: string) {
  if (!executionKey.test(executionId) || !/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid result key')
}

export function candidatePath(root: string, executionId: string, digest: string) {
  checkResultKey(executionId, digest)
  return join(root, 'candidates', executionId + '-' + digest + '.candidate')
}

export function assertDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) throw new Error('Invalid result directory')
}

export function readVerifiedFile(path: string, digest: string) {
  const identity = lstatSync(path)
  if (!identity.isFile() || identity.nlink !== 1 || identity.size < 1 || identity.size > maxResultBytes) {
    throw new Error('Invalid result file')
  }
  const handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = fstatSync(handle)
    if (opened.ino !== identity.ino || opened.dev !== identity.dev || !opened.isFile() || opened.nlink !== 1) {
      throw new Error('Result file changed')
    }
    const data = Buffer.alloc(identity.size + 1)
    let offset = 0
    while (offset < data.length) {
      const read = readSync(handle, data, offset, data.length - offset, null)
      if (!read) break
      offset += read
    }
    const body = data.subarray(0, offset)
    if (offset !== identity.size || createHash('sha256').update(body).digest('hex') !== digest) {
      throw new Error('Result file does not match its digest')
    }
    return body
  } finally {
    closeSync(handle)
  }
}

export function stageCandidate(root: string, executionId: string, text: string, digest: string) {
  const body = Buffer.from(text, 'utf8')
  if (!body.length || body.length > maxResultBytes) throw new Error('Invalid candidate')
  const destination = candidatePath(root, executionId, digest)
  const dir = dirname(destination)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  assertDirectory(dir)
  if (lstatSync(destination, { throwIfNoEntry: false })) {
    readVerifiedFile(destination, digest)
    return
  }
  writePrivateFile(destination, body)
}

export function writePrivateFile(destination: string, body: Buffer) {
  const temporary = join(dirname(destination), randomUUID() + '.partial')
  try {
    const handle = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(handle, body)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
    if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error('Result file already exists')
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
}
