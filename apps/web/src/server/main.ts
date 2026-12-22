// Local Web process entry. The server itself enforces loopback binding and same-origin cookie security.
import { startWebServer } from './index.js'

const server = await startWebServer()
console.log(`Mofang local Web: ${server.url}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void server.close().then(() => process.exit(0), () => process.exit(1))
  })
}
