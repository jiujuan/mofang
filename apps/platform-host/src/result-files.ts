// Host result file store: private immutable objects with candidate verification and format checks.
import { lstatSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ResultFileError, type RegisteredResult, type ResultSource } from '@mofang/platform-core'
import { assertDirectory, candidatePath, checkResultKey, readVerifiedFile, writePrivateFile } from './stage-candidate.js'

type DeliverySource = ResultSource & { objectRef: string }

function verifiedText(body: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
  if (!text.trim() || text.includes('\0')) throw new Error('Invalid text')
  return text
}

function fileNameOf(objectRef: string, executionId: string) {
  const prefix = executionId + '/'
  if (!objectRef.startsWith(prefix)) throw new Error('Invalid object reference')
  const name = objectRef.slice(prefix.length)
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name) || name.includes('..')) {
    throw new Error('Invalid object name')
  }
  return name
}

function checkPublishable(body: Buffer, name: string) {
  let text: string
  try {
    text = verifiedText(body)
  } catch {
    throw new ResultFileError({ status: 'invalid', reason: 'invalid_result_text' })
  }
  if (/\bMOFANG_TEST_SECRET\b|-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\bauthorization:\s*bearer\s+[\w.+/=-]{12,}/i.test(text)) {
    throw new ResultFileError({ status: 'invalid', reason: 'sensitive_result' })
  }
  const lower = name.toLowerCase()
  if (lower.endsWith('.json')) {
    try {
      JSON.parse(text)
    } catch {
      throw new ResultFileError({ status: 'invalid', reason: 'invalid_json' })
    }
  }
  if (lower.endsWith('.pdf') && !text.startsWith('%PDF-')) {
    throw new ResultFileError({ status: 'invalid', reason: 'invalid_pdf' })
  }
}

export function createResultFiles(candidateRoot: string, objectRoot: string) {
  function resultPath(source: DeliverySource) {
    checkResultKey(source.executionId, source.sha256)
    const name = fileNameOf(source.objectRef, source.executionId)
    return join(objectRoot, source.executionId, name)
  }

  function readCandidate(source: DeliverySource) {
    const candidate = candidatePath(candidateRoot, source.executionId, source.sha256)
    try {
      assertDirectory(dirname(candidate))
      return readVerifiedFile(candidate, source.sha256)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new ResultFileError({ status: 'missing', reason: 'candidate_missing' })
      }
      throw new ResultFileError({ status: 'invalid', reason: 'candidate_integrity_failed' })
    }
  }

  return {
    verify(source: DeliverySource) {
      const name = fileNameOf(source.objectRef, source.executionId)
      checkPublishable(readCandidate(source), name)
    },

    publish(source: DeliverySource): number {
      const output = resultPath(source)
      const name = fileNameOf(source.objectRef, source.executionId)
      mkdirSync(objectRoot, { recursive: true, mode: 0o700 })
      assertDirectory(objectRoot)
      const directory = dirname(output)
      mkdirSync(directory, { mode: 0o700, recursive: true })
      assertDirectory(directory)
      if (!lstatSync(output, { throwIfNoEntry: false })) {
        const data = readCandidate(source)
        checkPublishable(data, name)
        writePrivateFile(output, data)
      }
      let verified: Buffer
      try {
        verified = readVerifiedFile(output, source.sha256)
      } catch {
        throw new ResultFileError({ status: 'invalid', reason: 'object_integrity_failed' })
      }
      checkPublishable(verified, name)
      return verified.length
    },

    read(file: RegisteredResult): string {
      const path = resultPath({ ...file, objectRef: file.objectRef })
      assertDirectory(objectRoot)
      assertDirectory(dirname(path))
      const data = readVerifiedFile(path, file.sha256)
      if (file.sizeBytes !== data.length) throw new Error('Invalid object size')
      return verifiedText(data)
    },

    discard(source: ResultSource) {
      const path = candidatePath(candidateRoot, source.executionId, source.sha256)
      try {
        assertDirectory(dirname(path))
        rmSync(path, { force: true })
      } catch {
        // A leftover private candidate has no public reference.
      }
    },
  }
}
