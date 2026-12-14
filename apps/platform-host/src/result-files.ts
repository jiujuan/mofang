import { lstatSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ResultFileError, type RegisteredResult, type ResultSource } from '@mofang/platform-core'
import { assertDirectory, candidatePath, checkResultKey, readVerifiedFile, writePrivateFile } from './stage-candidate.js'

function verifiedText(body: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
  if (!text.trim() || text.includes('\0')) throw new Error('Invalid Markdown text')
  return text
}

function checkPublishable(body: Buffer) {
  let text: string
  try {
    text = verifiedText(body)
  } catch {
    throw new ResultFileError({ status: 'invalid', reason: 'invalid_result_text' })
  }
  if (/\bMOFANG_TEST_SECRET\b|-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\bauthorization:\s*bearer\s+[\w.+/=-]{12,}/i.test(text)) {
    throw new ResultFileError({ status: 'invalid', reason: 'sensitive_result' })
  }
}

export function createResultFiles(candidateRoot: string, objectRoot: string) {
  function resultPath(source: ResultSource) {
    checkResultKey(source.executionId, source.sha256)
    return join(objectRoot, source.executionId, 'result.md')
  }

  return {
    publish(source: ResultSource): number {
      const output = resultPath(source)
      mkdirSync(objectRoot, { recursive: true, mode: 0o700 })
      assertDirectory(objectRoot)
      const directory = dirname(output)
      mkdirSync(directory, { mode: 0o700, recursive: true })
      assertDirectory(directory)
      if (!lstatSync(output, { throwIfNoEntry: false })) {
        const candidate = candidatePath(candidateRoot, source.executionId, source.sha256)
        let data: Buffer
        try {
          assertDirectory(dirname(candidate))
          data = readVerifiedFile(candidate, source.sha256)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new ResultFileError({ status: 'missing', reason: 'candidate_missing' })
          }
          throw new ResultFileError({ status: 'invalid', reason: 'candidate_integrity_failed' })
        }
        checkPublishable(data)
        writePrivateFile(output, data)
      }
      let verified: Buffer
      try {
        verified = readVerifiedFile(output, source.sha256)
      } catch {
        throw new ResultFileError({ status: 'invalid', reason: 'object_integrity_failed' })
      }
      checkPublishable(verified)
      return verified.length
    },

    read(file: RegisteredResult): string {
      if (file.objectRef !== file.executionId + '/result.md') throw new Error('Invalid object reference')
      const path = resultPath(file)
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
