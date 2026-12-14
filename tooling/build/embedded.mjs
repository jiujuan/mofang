import process from 'node:process'
import { build } from 'esbuild'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { createRequire } from 'node:module'

const host = basename(process.cwd()) === 'platform-host'
const storage = resolve('../../packages/storage')
await build({
  entryPoints: host ? ['src/embedded.ts'] : ['src/embedded.ts', 'src/smoke-worker.ts'],
  outdir: 'dist',
  bundle: true, platform: 'node', target: 'node24', format: 'cjs',
  plugins: [{
    name: 'sqlite-runtime',
    setup(builder) {
      builder.onResolve({ filter: /^better-sqlite3$/ }, () => ({
        path: './vendor/better-sqlite3/lib/index.js', external: true,
      }))
    },
  }],
})
await writeFile('dist/package.json', '{"type":"commonjs"}\n')
if (host) {
  // Preserve the driver's own prebuild resolution outside the Electron archive.
  const require = createRequire(resolve(storage, 'package.json'))
  const driver = resolve(require.resolve('better-sqlite3/package.json'), '..')
  const vendor = 'dist/vendor/better-sqlite3'
  await mkdir(vendor, { recursive: true })
  for (const part of ['lib', 'prebuilds', 'LICENSE']) {
    await cp(resolve(driver, part), resolve(vendor, part), { recursive: true })
  }
  await cp(resolve(storage, 'src/sqlite/migrations'), 'dist/migrations', { recursive: true })
  await build({
    entryPoints: ['src/export-api.ts', 'src/transports/http/index.ts'],
    outdir: 'dist', outbase: 'src', platform: 'node', format: 'esm', target: 'node24',
    outExtension: { '.js': '.mjs' }, bundle: true, packages: 'external',
  })
}
