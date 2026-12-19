import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { attachmentLimits } from '@mofang/contracts/public'
import type { InputObjectStore } from '@mofang/platform-core/dependencies'

const objectRefPattern = /^input-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const maxInputBytes = attachmentLimits.maxFileBytes

function assertDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) throw new Error('Invalid input object directory')
}

function checkedPath(root: string, objectRef: string) {
  if (!objectRefPattern.test(objectRef)) throw new Error('Invalid input object reference')
  return join(root, objectRef)
}

function readVerifiedFile(path: string, digest: string) {
  const identity = lstatSync(path)
  if (!identity.isFile() || identity.nlink !== 1 || identity.size < 1 || identity.size > maxInputBytes) {
    throw new Error('Invalid input object file')
  }
  const handle = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const opened = fstatSync(handle)
    if (opened.ino !== identity.ino || opened.dev !== identity.dev || !opened.isFile() || opened.nlink !== 1) {
      throw new Error('Input object changed')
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
      throw new Error('Input object does not match its digest')
    }
    return body
  } finally {
    closeSync(handle)
  }
}

function writePrivateFile(destination: string, body: Buffer) {
  const temporary = join(dirname(destination), randomUUID() + '.partial')
  try {
    const handle = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(handle, body)
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }
    if (lstatSync(destination, { throwIfNoEntry: false })) throw new Error('Input object already exists')
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
}

/**
 * Immutable, private input object store. References are platform-issued identifiers; no caller
 * supplied path is ever joined into the root. Files are created once, fsynced and verified by
 * digest on every read, mirroring the result object storage guarantees.
 */
export function createInputObjects(root: string): InputObjectStore {
  function ensureRoot() {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    assertDirectory(root)
  }

  return {
    put(objectRef: string, bytes: Uint8Array): void {
      const path = checkedPath(root, objectRef)
      if (!bytes.length || bytes.length > maxInputBytes) throw new Error('Invalid input object size')
      ensureRoot()
      writePrivateFile(path, Buffer.from(bytes))
      const stored = lstatSync(path)
      if (!stored.isFile() || stored.nlink !== 1 || stored.size !== bytes.length) {
        rmSync(path, { force: true })
        throw new Error('Invalid stored input object')
      }
    },

    read(objectRef: string, sha256: string, sizeBytes: number): Uint8Array {
      const path = checkedPath(root, objectRef)
      ensureRoot()
      const data = readVerifiedFile(path, sha256)
      if (data.length !== sizeBytes) throw new Error('Invalid input object size')
      return new Uint8Array(data)
    },

    remove(objectRef: string): void {
      const path = checkedPath(root, objectRef)
      if (!lstatSync(root, { throwIfNoEntry: false })) return
      assertDirectory(root)
      rmSync(path, { force: true })
    },
  }
}
