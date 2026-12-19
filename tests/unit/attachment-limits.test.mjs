// AR-T04 fix 1: attachment limits have one authoritative source in the public contract.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { attachmentLimits, attachmentLimitsSchema } from '../../packages/contracts/dist/public/index.js'
import { defaultInputUploadLimits, validateUploadBatch } from '../../packages/platform-core/dist/index.js'

test('attachment limits are defined once in the contract and reused by the host defaults', () => {
  assert.deepEqual(attachmentLimits, { maxCount: 4, maxFileBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024 })
  assert.deepEqual(attachmentLimitsSchema.parse({
    max_count: attachmentLimits.maxCount,
    max_file_bytes: attachmentLimits.maxFileBytes,
    max_total_bytes: attachmentLimits.maxTotalBytes,
  }), {
    max_count: attachmentLimits.maxCount,
    max_file_bytes: attachmentLimits.maxFileBytes,
    max_total_bytes: attachmentLimits.maxTotalBytes,
  })
  assert.equal(defaultInputUploadLimits.maxCount, attachmentLimits.maxCount)
  assert.equal(defaultInputUploadLimits.maxFileBytes, attachmentLimits.maxFileBytes)
  assert.equal(defaultInputUploadLimits.maxTotalBytes, attachmentLimits.maxTotalBytes)
})

test('the host rejects uploads beyond the shared count and byte budgets', () => {
  const file = (name, size) => ({ name, content_base64: Buffer.alloc(size, 0x61).toString('base64') })
  const hash = bytes => createHash(bytes)
  const tooMany = Array.from({ length: attachmentLimits.maxCount + 1 }, (_, index) => file('f' + index + '.txt', 1))
  const countResult = validateUploadBatch({ files: tooMany, hashBytes: hash })
  assert.deepEqual(countResult.issues.map(issue => issue.code), ['too_many_files'])

  const oversized = validateUploadBatch({ files: [file('big.txt', attachmentLimits.maxFileBytes + 1)], hashBytes: hash })
  assert.deepEqual(oversized.issues.map(issue => issue.code), ['file_too_large'])

  const perFile = Math.floor(attachmentLimits.maxTotalBytes / (attachmentLimits.maxCount - 1)) + 1
  const totalResult = validateUploadBatch({
    files: Array.from({ length: attachmentLimits.maxCount - 1 }, (_, index) => file('t' + index + '.txt', perFile)),
    hashBytes: hash,
  })
  assert.deepEqual(totalResult.issues.map(issue => issue.code), ['total_size_exceeded'])
})

function createHash(bytes) {
  let value = 0
  for (const byte of bytes) value = (value * 31 + byte) >>> 0
  return value.toString(16).padStart(8, '0').repeat(8)
}
