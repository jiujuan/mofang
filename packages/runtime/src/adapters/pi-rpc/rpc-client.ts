// Pi RPC connection client for execution: JSONL framing, request correlation and teardown.
import type { ChildProcess } from 'node:child_process'
import { abortable } from '../contract.js'
import {
  createJsonlDecoder, createJsonlRpc, defaultMaxLineBytes, defaultMaxOutputBytes,
  type JsonlDecoder,
} from '../engine-process.js'
import { rpcRecord, type PiRpcRecord } from './pi-probe-rpc.js'
import type { ExtensionUiResponse } from './pi-tool-bridge.js'

export { abortable }

export function createRpcDecoder(
  emit: (record: PiRpcRecord) => void,
  maxLine = defaultMaxLineBytes,
  maxOutput = defaultMaxOutputBytes,
): JsonlDecoder {
  return createJsonlDecoder(emit, rpcRecord, { maxLine, maxOutput })
}

export function connectPiRpc(
  child: ChildProcess,
  onEvent: (event: PiRpcRecord) => void,
  onExtensionUiRequest?: (record: PiRpcRecord) => void,
) {
  const transport = createJsonlRpc<PiRpcRecord>({
    child,
    parseLine: rpcRecord,
    readResponse(record) {
      if (record.type !== 'response') return null
      return {
        // rpcRecord 已校验 response 的 id / command / success 字段类型。
        id: record.id as string,
        correlation: record.command as string,
        ok: record.success === true,
        data: record.data,
      }
    },
    correlationFor: method => method,
    encodeRequest: (id, type, data) => JSON.stringify({ ...data, type, id: String(id) }) + '\n',
    onEvent: record => {
      if (record.type === 'extension_ui_request' && onExtensionUiRequest) onExtensionUiRequest(record)
      else onEvent(record)
    },
  })
  return {
    failed: transport.failed,
    issue: transport.issue,
    exit: transport.exit,
    stderrDiagnostic: transport.stderrDiagnostic,
    request(type: string, data: Record<string, unknown> = {}, signal?: AbortSignal) {
      return transport.request(type, data, signal)
    },
    sendExtensionUiResponse(id: string, response: ExtensionUiResponse) {
      transport.send(JSON.stringify({ type: 'extension_ui_response', id, ...response }) + '\n')
    },
    close: transport.close,
  }
}
