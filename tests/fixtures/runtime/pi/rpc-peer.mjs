import process from 'node:process'
import { createInterface } from 'node:readline'

const route = process.argv[process.argv.indexOf('--model') + 1]
const lines = createInterface({ input: process.stdin })
const send = record => process.stdout.write(JSON.stringify(record) + '\n')

lines.on('line', line => {
  const { type, id } = JSON.parse(line)
  const respond = data => send({ type: 'response', id, command: type, success: true, data })
  if (type === 'get_state') {
    if (route === 'agnes-cn/agnes-3.0-flash') {
      send({ type: 'response', id, command: 'set_model', success: true })
      return
    }
    respond({ model: { provider: 'mofang-magpie', id: route }, autoCompactionEnabled: false, sessionId: 'pi-session-probe' })
  } else if (type === 'set_auto_retry') {
    respond()
  } else if (type === 'prompt') {
    respond({ disposition: 'started' })
    send({ type: 'future.event' })
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'MOFANG_OK' }] } })
    send({ type: 'agent_end' })
    send({ type: 'agent_settled', aborted: false })
  }
})
