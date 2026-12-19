import { randomUUID } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  attachmentLimits, operationFailure, uploadInputsOperation,
  type InputRef, type Operation, type UploadInputsResult,
} from '@mofang/contracts/public'

const maxSelectedFiles = attachmentLimits.maxCount
const maxSelectedFileBytes = attachmentLimits.maxFileBytes

const workspaceIdSchema = uploadInputsOperation.input.shape.workspace_id

function checkInput(raw: unknown): string | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const keys = Object.keys(raw)
  if (keys.length !== 1 || keys[0] !== 'workspace_id') return undefined
  const parsed = workspaceIdSchema.safeParse((raw as { workspace_id?: unknown }).workspace_id)
  return parsed.success ? parsed.data : undefined
}

type DesktopResultLike = { request_id: string; trace_id: string } &
  ({ ok: true; data: unknown } | { ok: false; error: Extract<ReturnType<typeof operationFailure>, { ok: false }>['error'] })

export interface InputUploadContext {
  signal: AbortSignal
  isCurrent(): boolean
}

export interface InputUploadDeps {
  invoke(operation: Operation, input: unknown, metadata: unknown, signal: AbortSignal): Promise<DesktopResultLike>
  chooseFiles(): Promise<readonly string[]>
}

async function readBounded(path: string): Promise<Buffer | undefined> {
  const info = await stat(path)
  if (!info.isFile()) return undefined
  const size = Math.min(info.size, maxSelectedFileBytes + 1)
  if (size <= 0) return Buffer.alloc(0)
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const { bytesRead } = await handle.read(buffer, offset, size - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    return buffer.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

/**
 * Desktop Main adapter for `HostFiles.chooseAndUpload`: only Main can open file paths. It reads a
 * bounded byte slice per selected file and hands safe names plus bytes to the platform upload
 * operation; no host path crosses into the platform or renderer.
 */
export function createInputUploadAccess({ invoke, chooseFiles }: InputUploadDeps) {
  return async function uploadInputs(raw: unknown, context: InputUploadContext): Promise<DesktopResultLike> {
    const trace = randomUUID()
    const workspaceId = checkInput(raw)
    if (!workspaceId) return operationFailure(trace, trace, 'MALFORMED_REQUEST', 'transport')
    const current = () => !context.signal.aborted && context.isCurrent()
    if (!current()) return operationFailure(trace, trace, 'ACCESS_DENIED', 'transport')
    let selected: readonly string[]
    try {
      selected = await chooseFiles()
    } catch {
      return operationFailure(trace, trace, 'INPUT_INVALID', 'transport')
    }
    if (!current()) return operationFailure(trace, trace, 'ACCESS_DENIED', 'transport')
    if (selected.length === 0) return { request_id: trace, trace_id: trace, ok: true, data: [] }
    if (selected.length > maxSelectedFiles) return operationFailure(trace, trace, 'INPUT_TOO_MANY', 'transport')
    const files: { name: string; content_base64: string }[] = []
    try {
      for (const path of selected) {
        const body = await readBounded(path)
        if (!body) return operationFailure(trace, trace, 'INPUT_INVALID', 'transport')
        files.push({ name: basename(path), content_base64: body.toString('base64') })
      }
    } catch {
      return operationFailure(trace, trace, 'INPUT_INVALID', 'transport')
    }
    if (!current()) return operationFailure(trace, trace, 'ACCESS_DENIED', 'transport')
    const result = await invoke(uploadInputsOperation, { workspace_id: workspaceId, files }, {
      request_id: trace, idempotency_key: randomUUID(),
    }, context.signal)
    if (!result.ok) return result
    const parsed = uploadInputsOperation.output.safeParse(result.data)
    if (!parsed.success) return operationFailure(trace, trace, 'INTERNAL_ERROR', 'transport')
    const refs: InputRef[] = (parsed.data as UploadInputsResult).input_refs
    return { request_id: trace, trace_id: trace, ok: true, data: refs }
  }
}
