import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { ServerResponse } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'

export const smokeMarkdown = '# 回环交付\n<script>window.smokeExecuted = true</script>\n![本地](file:///private.png)\n[链接](file:///private.md)'
export const lengthChunks = Array.from({ length: 12 }, (_, index) =>
  `长回答第 ${index + 1} 段：` + '内容用于验证流式增长与贴底跟随。'.repeat(8))
export const lengthAnswer = lengthChunks.join('')

export interface SmokeGatewayRequest {
  model: string
  at: number
  mode: 'success' | 'hold' | 'denied' | 'limited' | 'disconnect' | 'length'
  held: boolean
  released: boolean
}

export async function startTaskSmokeGateway() {
  const requests: string[] = []
  const trace: SmokeGatewayRequest[] = []
  const releases: (() => void)[] = []
  let routeForResponse: 'success' | 'hold' | 'denied' | 'limited' | 'disconnect' | 'length' = 'success'
  let lengthAttempts = 0
  function respond(response: ServerResponse, model: string, hold: boolean, entry?: SmokeGatewayRequest) {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta: Record<string, string>, finish_reason: string | null) => response.write('data: ' + JSON.stringify({
      id: 'desktop-smoke', created: 1, model, object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
    send({ role: 'assistant', content: smokeMarkdown }, null)
    const finish = () => {
      if (response.destroyed) return
      send({}, 'stop')
      response.end('data: [DONE]\n\n')
    }
    if (hold) releases.push(() => { if (entry) entry.released = true; finish() })
    else finish()
  }
  async function respondLength(response: ServerResponse, model: string, first: boolean) {
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta: Record<string, string>, finish_reason: string | null) => response.write('data: ' + JSON.stringify({
      id: 'desktop-smoke', created: 1, model, object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
    if (first) {
      for (const [index, content] of lengthChunks.entries()) {
        if (response.destroyed) return
        send({ ...(index === 0 ? { role: 'assistant' } : {}), content }, null)
        await delay(60)
      }
    } else if (!response.destroyed) {
      send({ content: '续写收尾。' }, null)
    }
    if (!response.destroyed) {
      send({}, first ? 'length' : 'stop')
      response.end('data: [DONE]\n\n')
    }
  }
  const server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    request.setEncoding('utf8')
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const { model, tools, stream } = JSON.parse(body)
      assert.equal(stream, true)
      assert.ok(!tools?.length)
      assert.equal(request.headers['x-magpie-account'], model.split('/')[0] + '/desktop-smoke')
      assert.match(String(request.headers['x-magpie-session']), /^mofang-[0-9a-f-]{36}$/)
      requests.push(model)
      const mode = routeForResponse
      const entry: SmokeGatewayRequest = { model, at: Date.now(), mode, held: mode === 'hold', released: mode !== 'hold' }
      trace.push(entry)
      if (mode !== 'length') routeForResponse = 'success'
      if (mode === 'denied' || mode === 'limited') {
        response.writeHead(mode === 'denied' ? 403 : 429, { 'content-type': 'application/json', 'retry-after': '90' })
          .end(JSON.stringify({ error: { code: mode, message: mode } }))
      } else if (mode === 'disconnect') response.destroy()
      else if (mode === 'length') void respondLength(response, model, ++lengthAttempts === 1)
      else respond(response, model, mode === 'hold', entry)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Smoke gateway could not listen')
  return {
    origin: 'http://127.0.0.1:' + address.port,
    requests,
    trace,
    holding() { return releases.length },
    next(mode: typeof routeForResponse) {
      routeForResponse = mode
      if (mode === 'length') lengthAttempts = 0
    },
    finish() { for (const pending of releases.splice(0)) pending() },
    close() { server.close(); server.closeAllConnections() },
  }
}
