import console from 'node:console'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  compatibilityMatrix, findCodex, probeCodexSummary, probeError, runCodexProbe,
} from './codex-rpc.mjs'

// Codex App Server probe CLI. Discovery is read-only: only initialize + initialized are sent,
// and no thread or turn is created, so the probe can never trigger inference.
export function parseArguments(args) {
  if (!args.length) return { mode: 'discovery' }
  if (args.length === 1 && args[0] === '--matrix') return { mode: 'matrix' }
  throw probeError('usage: node tooling/probes/codex-app-server.mjs [--matrix]')
}

export async function readOnlyProbe({ find = findCodex, check = runCodexProbe } = {}) {
  const codex = await probeCodexSummary({ find, check })
  return { codex, matrix: compatibilityMatrix }
}

async function main(args) {
  const options = parseArguments(args)
  const result = options.mode === 'matrix'
    ? { matrix: compatibilityMatrix }
    : await readOnlyProbe()
  console.log(JSON.stringify(result, null, 2))
  if (options.mode === 'discovery' && !['ready', 'missing'].includes(result.codex.status)) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2)).catch(error => {
    console.error(typeof error.code === 'string' ? error.code : 'probe_failed')
    process.exitCode = 1
  })
}
