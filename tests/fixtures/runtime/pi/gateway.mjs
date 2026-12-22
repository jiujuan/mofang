import { createServer } from 'node:http'
import { clearTimeout, setTimeout } from 'node:timers'
import { listen, readBounded } from '../../../../tooling/probes/pi-rpc.mjs'

export async function mockGateway(scenario) {
  const requests = []
  const accountPins = []
  let started
  const onRequest = new Promise(resolve => { started = resolve })
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    const input = JSON.parse(await readBounded(request))
    const tools = Array.isArray(input.tools) ? input.tools.map(item => item.function?.name ?? item.name) : []
    requests.push({ model: input.model, stream: input.stream, hasTools: tools.length > 0, tools })
    accountPins.push(request.headers['x-magpie-account'] ?? null)
    const status = { auth: 401, denied: 403, limited: 429, quota: 429, failed: 503 }[scenario]
    if (status) {
      response.writeHead(status, { 'content-type': 'application/json', 'retry-after': '90' })
        .end(JSON.stringify({ error: { code: scenario === 'quota' ? 'insufficient_quota' : scenario, message: scenario } }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta, finish_reason) => response.write('data: ' + JSON.stringify({
      id: 'probe', created: 1, model: input.model, object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
    send({ role: 'assistant', content: 'MOFANG_OK' }, null)
    started()
    if (scenario === 'hold') return
    if (scenario === 'disconnect') {
      const timer = setTimeout(() => response.destroy(), 50)
      response.once('close', () => clearTimeout(timer))
      return
    }
    send({}, scenario === 'truncated' ? 'length' : 'stop')
    response.end('data: [DONE]\n\n')
  })
  const origin = await listen(server)
  return {
    origin, requests, accountPins, onRequest,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
