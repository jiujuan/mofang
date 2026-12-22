// Loopback gateway that asks for one native tool call, then settles with a text answer.
import { createServer } from 'node:http'
import { listen, readBounded } from '../../../../tooling/probes/pi-rpc.mjs'

export async function toolGateway({
  toolName = 'bash',
  args = { command: 'touch marker.txt' },
  answer = 'MOFANG_OK',
} = {}) {
  const requests = []
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    const input = JSON.parse(await readBounded(request))
    const tools = Array.isArray(input.tools) ? input.tools.map(item => item.function?.name ?? item.name) : []
    requests.push({ model: input.model, stream: input.stream, hasTools: tools.length > 0, tools, messages: input.messages })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta, finish_reason) => response.write('data: ' + JSON.stringify({
      id: 'probe', created: 1, model: input.model, object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
    const hasToolResult = Array.isArray(input.messages) && input.messages.some(message => message.role === 'tool')
    if (!hasToolResult) {
      send({ role: 'assistant', tool_calls: [{ index: 0, id: 'call-mofang-1', type: 'function',
        function: { name: toolName, arguments: JSON.stringify(args) } }] }, null)
      send({}, 'tool_calls')
    } else {
      send({ role: 'assistant', content: answer }, null)
      send({}, 'stop')
    }
    response.end('data: [DONE]\n\n')
  })
  const origin = await listen(server)
  return {
    origin, requests,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
