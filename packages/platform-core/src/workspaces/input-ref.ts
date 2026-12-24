import { attachmentLimits, type OperationErrorCode } from '@mofang/contracts/public'
import { containsSensitiveContent } from '../context/sensitive-filter.js'

export interface InputUploadLimits {
  maxCount: number
  maxFileBytes: number
  maxTotalBytes: number
}

export interface InputObjectStore {
  /** Writes a new immutable object. Existing references are never overwritten. */
  put(objectRef: string, bytes: Uint8Array): void
  remove(objectRef: string): void
  /** Reads and verifies the stored bytes against the expected digest and size. */
  read(objectRef: string, sha256: string, sizeBytes: number): Uint8Array
}

export const defaultInputUploadLimits: InputUploadLimits = Object.freeze({
  maxCount: attachmentLimits.maxCount,
  maxFileBytes: attachmentLimits.maxFileBytes,
  maxTotalBytes: attachmentLimits.maxTotalBytes,
})

export const defaultInputRefTtlMs = 24 * 60 * 60 * 1000

export const supportedInputMediaTypes = [
  'text/csv', 'text/tab-separated-values', 'text/plain', 'text/markdown', 'application/json', 'application/pdf',
] as const

export type SupportedInputMediaType = typeof supportedInputMediaTypes[number]
type InputContentKind = 'text' | 'json' | 'pdf'

const extensionTypes: Record<string, { mediaType: SupportedInputMediaType; kind: InputContentKind }> = {
  csv: { mediaType: 'text/csv', kind: 'text' },
  tsv: { mediaType: 'text/tab-separated-values', kind: 'text' },
  txt: { mediaType: 'text/plain', kind: 'text' },
  md: { mediaType: 'text/markdown', kind: 'text' },
  json: { mediaType: 'application/json', kind: 'json' },
  pdf: { mediaType: 'application/pdf', kind: 'pdf' },
}

export interface NormalizedInputName {
  name: string
  nameKey: string
}

export function inputNameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase()
}

function hasControlOrPathCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!
    if (code <= 0x1f || code === 0x7f || character === '/' || character === '\\' || character === ':') return true
  }
  return false
}

/**
 * Normalizes a display name without accepting any host path or control character. The key is used
 * for duplicate detection (case/width-insensitive) while the display name keeps the user's casing.
 */
export function normalizeInputName(raw: string): NormalizedInputName | undefined {
  const name = raw.normalize('NFC').trim()
  if (name.length < 1 || name.length > 255) return undefined
  if (hasControlOrPathCharacter(name)) return undefined
  if (name === '.' || name === '..') return undefined
  if (containsSensitiveContent(name)) return undefined
  return { name, nameKey: inputNameKey(name) }
}

export interface InputIssue {
  field: string
  code: string
  errorCode: OperationErrorCode
}

export interface ValidatedInputFile {
  index: number
  name: string
  nameKey: string
  mediaType: SupportedInputMediaType
  sizeBytes: number
  sha256: string
  bytes: Uint8Array
}

const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function base64Value(character: string): number {
  const value = base64Alphabet.indexOf(character)
  if (value < 0) throw new Error('Invalid base64 character')
  return value
}

export function decodeBase64Strict(value: string): Uint8Array | undefined {
  if (value.length < 4 || value.length % 4 !== 0 || !base64Pattern.test(value)) return undefined
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const output = new Uint8Array(value.length / 4 * 3 - padding)
  let offset = 0
  for (let index = 0; index < value.length; index += 4) {
    const first = base64Value(value[index]!)
    const second = base64Value(value[index + 1]!)
    const thirdChar = value[index + 2]!
    const fourthChar = value[index + 3]!
    const third = thirdChar === '=' ? 0 : base64Value(thirdChar)
    const fourth = fourthChar === '=' ? 0 : base64Value(fourthChar)
    const bits = (first << 18) | (second << 12) | (third << 6) | fourth
    if (offset < output.length) output[offset++] = (bits >>> 16) & 0xff
    if (offset < output.length) output[offset++] = (bits >>> 8) & 0xff
    if (offset < output.length) output[offset++] = bits & 0xff
  }
  return output
}

// Strict UTF-8 decoder keeps binary or malformed text out of the accepted input set without Node APIs.
export function decodeUtf8Strict(bytes: Uint8Array): string | undefined {
  let output = ''
  let index = 0
  while (index < bytes.length) {
    const first = bytes[index]!
    let code: number
    let extra: number
    let minimum: number
    if (first <= 0x7f) {
      code = first
      extra = 0
      minimum = 0
    } else if (first >= 0xc2 && first <= 0xdf) {
      code = first & 0x1f
      extra = 1
      minimum = 0x80
    } else if (first >= 0xe0 && first <= 0xef) {
      code = first & 0x0f
      extra = 2
      minimum = 0x800
    } else if (first >= 0xf0 && first <= 0xf4) {
      code = first & 0x07
      extra = 3
      minimum = 0x10000
    } else {
      return undefined
    }
    if (index + extra >= bytes.length) return undefined
    for (let offset = 1; offset <= extra; offset++) {
      const next = bytes[index + offset]!
      if ((next & 0xc0) !== 0x80) return undefined
      code = (code << 6) | (next & 0x3f)
    }
    if (code < minimum || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return undefined
    output += String.fromCodePoint(code)
    index += extra + 1
  }
  return output
}

function inputKindFor(name: string): { mediaType: SupportedInputMediaType; kind: InputContentKind } | undefined {
  const dot = name.lastIndexOf('.')
  if (dot < 0 || dot === name.length - 1) return undefined
  return extensionTypes[name.slice(dot + 1).toLowerCase()]
}

export function checkContent(kind: InputContentKind, bytes: Uint8Array): boolean {
  if (kind === 'pdf') {
    if (bytes.length < 5) return false
    return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
  }
  const text = decodeUtf8Strict(bytes)
  if (text === undefined || text.includes('\u0000')) return false
  if (kind === 'json') {
    try {
      JSON.parse(text.startsWith('\uFEFF') ? text.slice(1) : text)
    } catch {
      return false
    }
  }
  return true
}

export interface ValidateUploadInput {
  files: readonly { name: string; content_base64: string }[]
  limits?: InputUploadLimits
  hashBytes(bytes: Uint8Array): string
}

export interface ValidatedUploadBatch {
  files: ValidatedInputFile[]
  issues: InputIssue[]
}

/**
 * Pure batch validation: limits, name normalization, duplicate names, actual byte size, strict
 * media type recognition, content checks and immutable digest calculation all run before storage.
 */
export function validateUploadBatch(input: ValidateUploadInput): ValidatedUploadBatch {
  const limits = input.limits ?? defaultInputUploadLimits
  const issues: InputIssue[] = []
  if (input.files.length > limits.maxCount) {
    return {
      files: [],
      issues: [{ field: 'files', code: 'too_many_files', errorCode: 'INPUT_TOO_MANY' }],
    }
  }
  const validated: ValidatedInputFile[] = []
  const seenNames = new Map<string, number>()
  let totalBytes = 0
  input.files.forEach((file, index) => {
    const prefix = `files[${index}]`
    const normalized = normalizeInputName(file.name)
    if (!normalized) {
      issues.push({ field: `${prefix}.name`, code: 'invalid_name', errorCode: 'INPUT_INVALID' })
      return
    }
    const bytes = file.content_base64.length === 0
      ? new Uint8Array(0)
      : decodeBase64Strict(file.content_base64)
    if (!bytes) {
      issues.push({ field: `${prefix}.content_base64`, code: 'invalid_base64', errorCode: 'INPUT_INVALID' })
      return
    }
    if (bytes.length === 0) {
      issues.push({ field: `${prefix}.content_base64`, code: 'empty_file', errorCode: 'INPUT_INVALID' })
      return
    }
    if (bytes.length > limits.maxFileBytes) {
      issues.push({ field: `${prefix}`, code: 'file_too_large', errorCode: 'INPUT_TOO_LARGE' })
      return
    }
    const type = inputKindFor(normalized.name)
    if (!type) {
      issues.push({ field: `${prefix}.name`, code: 'unsupported_type', errorCode: 'INPUT_UNSUPPORTED_TYPE' })
      return
    }
    if (!checkContent(type.kind, bytes)) {
      issues.push({ field: `${prefix}.content_base64`, code: 'invalid_content', errorCode: 'INPUT_INVALID' })
      return
    }
    if (seenNames.has(normalized.nameKey)) {
      issues.push({ field: `${prefix}.name`, code: 'duplicate_name', errorCode: 'INPUT_NAME_CONFLICT' })
      return
    }
    seenNames.set(normalized.nameKey, index)
    totalBytes += bytes.length
    validated.push({
      index, name: normalized.name, nameKey: normalized.nameKey, mediaType: type.mediaType,
      sizeBytes: bytes.length, sha256: input.hashBytes(bytes), bytes,
    })
  })
  if (totalBytes > limits.maxTotalBytes) {
    issues.push({ field: 'files', code: 'total_size_exceeded', errorCode: 'INPUT_TOO_LARGE' })
  }
  return { files: validated, issues }
}

export function issuesToPlatformError(issues: readonly InputIssue[], fallbackCode: OperationErrorCode = 'INPUT_INVALID') {
  const code = issues[0]?.errorCode ?? fallbackCode
  return { code, fieldErrors: issues.map(({ field, code: issueCode }) => ({ field, code: issueCode })) } as const
}
