import { writeFile } from 'node:fs/promises'
import { createHttpApp } from './transports/http/index.js'

const app = await createHttpApp()
try {
  await writeFile('openapi.v1.json', JSON.stringify(app.swagger(), null, 2) + '\n')
} finally {
  await app.close()
}
