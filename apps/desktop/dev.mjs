import process from 'node:process'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import electron from 'electron'
import { createServer } from 'vite'

const server = await createServer({ configFile: 'vite.config.ts' })
try {
  await server.listen()
  server.printUrls()
  const child = spawn(electron, ['.', '--mofang-dev', ...process.argv.slice(2)], { stdio: 'inherit' })
  const [code] = await once(child, 'exit')
  process.exitCode = code ?? 1
} finally {
  await server.close()
}
