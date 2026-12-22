// Browser fetch transport for public operations, including same-origin cookies and CSRF headers.
import {
  apiErrorSchema, operationErrorMessage, type ApiError, type CommandMetadata,
  type Operation, type OperationInput, type OperationOutput,
} from '@mofang/contracts/public'
import { httpRoutes } from './routes.js'

export interface HttpTransportOptions {
  baseUrl?: string
  fetch?: typeof fetch
  credentials?: RequestCredentials
}

function cookieValue(name: string) {
  try {
    return document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1)
  } catch {
    return undefined
  }
}

function failure(code: ApiError['code'], message = operationErrorMessage(code) ?? '请求未完成。'): ApiError {
  return { code, phase: 'transport', message, diagnostic_id: crypto.randomUUID() }
}

export class HttpTransport {
  private readonly baseUrl: string
  private readonly fetcher: typeof fetch
  private readonly credentials: RequestCredentials

  constructor(options: HttpTransportOptions = {}) {
    this.baseUrl = options.baseUrl?.replace(/\/$/, '') ?? ''
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.credentials = options.credentials ?? 'same-origin'
  }

  async invoke<T extends Operation>(
    operation: T,
    rawInput: OperationInput<T>,
    metadata?: CommandMetadata,
    signal?: AbortSignal,
  ): Promise<OperationOutput<T>> {
    const input = operation.input.safeParse(rawInput)
    if (!input.success) throw Object.assign(new Error(operationErrorMessage('MALFORMED_REQUEST')), failure('MALFORMED_REQUEST'))
    const route = httpRoutes[operation.name]
    if (!route) throw Object.assign(new Error(operationErrorMessage('CAPABILITY_REQUIRED')), failure('CAPABILITY_REQUIRED'))
    const values = input.data as Record<string, unknown>
    let path = route.path
    for (const key of route.params ?? []) {
      const value = values[key]
      if (value === undefined) throw Object.assign(new Error(operationErrorMessage('MALFORMED_REQUEST')), failure('MALFORMED_REQUEST'))
      path = path.replace(`:${key}`, encodeURIComponent(String(value)))
    }
    const headers: Record<string, string> = { accept: 'application/json' }
    if (metadata) headers['x-request-id'] = metadata.request_id
    if (operation.idempotency === 'required') {
      if (!metadata) throw Object.assign(new Error(operationErrorMessage('MALFORMED_REQUEST')), failure('MALFORMED_REQUEST'))
      headers['idempotency-key'] = metadata.idempotency_key
    }
    let body: string | undefined
    if (route.method === 'POST') {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(values)
      const csrf = cookieValue('mofang_csrf')
      if (csrf) headers['x-csrf-token'] = csrf
    } else {
      const query = new URLSearchParams()
      for (const key of route.query ?? []) {
        const value = values[key]
        if (value !== undefined) query.set(key, String(value))
      }
      if (query.size > 0) path += `?${query.toString()}`
    }
    let response: Response
    try {
      response = await this.fetcher(this.baseUrl + path, {
        method: route.method,
        headers,
        ...(body !== undefined ? { body } : {}),
        credentials: this.credentials,
        ...(signal ? { signal } : {}),
      })
    } catch (error) {
      if (signal?.aborted) throw error
      throw Object.assign(new Error(operationErrorMessage('PLATFORM_UNAVAILABLE')), failure('PLATFORM_UNAVAILABLE'))
    }
    const raw: unknown = await response.json().catch(() => undefined)
    if (!response.ok) {
      const parsed = apiErrorSchema.safeParse(raw)
      const error = parsed.success ? parsed.data : failure(response.status >= 500 ? 'INTERNAL_ERROR' : 'MALFORMED_REQUEST')
      throw Object.assign(new Error(error.message), error)
    }
    return operation.output.parse(raw) as OperationOutput<T>
  }
}
