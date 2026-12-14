import { startWorker } from './start-worker.js'

const origin = process.argv[3]
if (!origin || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)) throw new Error('Loopback smoke gateway required')
const routes = ['agnes-cn/agnes-2.5-flash', 'agnes-cn/agnes-3.0-flash', 'agnes/agnes-3.0-flash']

startWorker({
  probe: async () => ({
    runtime: { status: 'ready', version: '1.10.0' },
    gateway: { status: 'ready', routes: routes.map(route => ({ route, routing: 'exact' })) },
  }),
  execution: {
    locateGateway: async route => routes.includes(route)
      ? { origin, accountPin: route.split('/')[0] + '/desktop-smoke' }
      : undefined,
  },
})
