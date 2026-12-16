import { randomUUID } from 'node:crypto'
import { desktopReply, desktopRequest, type DesktopReply, type DesktopRequest } from '@mofang/contracts/internal'
import {
  agentRunSummaryOperation, commandMetadataSchema, continueTaskOperation, operationFailure, operationResponseSchema,
  retryTaskOperation, submitTaskOperation,
  type Operation, type OperationErrorCode,
} from '@mofang/contracts/public'

export function createHostRpc(generation: string, send: (request: DesktopRequest) => void, timeoutMs = 5000) {
  const pending = new Map<string, {
    operation: string; requestId: string; receive(reply: DesktopReply['response']): void; fail(code: OperationErrorCode): void
  }>()
  let connected = true

  return {
    async invoke(operation: Operation, raw: unknown, rawMetadata: unknown, signal: AbortSignal) {
      const id = randomUUID()
      const metadata = rawMetadata === undefined ? undefined : commandMetadataSchema.safeParse(rawMetadata)
      const fields = metadata?.success ? metadata.data : undefined
      const requestId = fields?.request_id ?? id
      const needsReceipt = operation.idempotency === 'required'
      const failure = (code: OperationErrorCode, sent = false) => operationFailure(requestId, id, code, 'transport', sent && needsReceipt)
      const input = operation.input.safeParse(raw)
      if (!input.success || (rawMetadata !== undefined && !fields) || Boolean(fields) !== needsReceipt) return failure('MALFORMED_REQUEST')
      if (!connected || signal.aborted) return failure('PLATFORM_UNAVAILABLE')
      const request = desktopRequest.parse({
        kind: 'desktop.request', version: 1, generation, id, operation: operation.name, request_id: requestId,
        ...(fields && { idempotency_key: fields.idempotency_key }), input: input.data,
      })
      return await new Promise<DesktopReply['response']>(resolve => {
        const finish = (result: DesktopReply['response']) => {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          pending.delete(id)
          resolve(result)
        }
        const abort = () => finish(failure('PLATFORM_UNAVAILABLE', true))
        const probes = operation.name === agentRunSummaryOperation.name || operation.name === submitTaskOperation.name ||
          operation.name === continueTaskOperation.name || operation.name === retryTaskOperation.name
        const budget = probes ? Math.max(timeoutMs, 7500) : timeoutMs
        const timer = setTimeout(() => finish(failure('PLATFORM_TIMEOUT', true)), budget)
        signal.addEventListener('abort', abort, { once: true })
        pending.set(id, {
          operation: operation.name, requestId,
          receive(reply) {
            const checked = operationResponseSchema(operation).safeParse(reply)
            finish(checked.success ? checked.data : failure('INTERNAL_ERROR', true))
          },
          fail: code => finish(failure(code, true)),
        })
        try {
          send(request)
        } catch {
          abort()
        }
      })
    },
    receive(raw: unknown) {
      const checked = desktopReply.safeParse(raw)
      if (!checked.success || checked.data.generation !== generation) return
      const reply = checked.data
      const request = pending.get(reply.id)
      if (request?.operation === reply.operation && request.requestId === reply.response.request_id) request.receive(reply.response)
    },
    disconnect() {
      connected = false
      for (const request of pending.values()) request.fail('PLATFORM_UNAVAILABLE')
    },
    get pendingCount() { return pending.size },
  }
}
