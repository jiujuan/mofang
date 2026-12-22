import console from 'node:console'
import process from 'node:process'
import { build } from 'esbuild'
import { cp, mkdir, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const targetIndex = process.argv.indexOf('--target')
const target = targetIndex === -1 ? undefined : process.argv[targetIndex + 1]
if (target !== 'host' && target !== 'worker') {
  console.error('Usage: node tooling/build/embedded.mjs --target <host|worker>')
  process.exit(1)
}
const host = target === 'host'
const storage = resolve('../../packages/storage')
await build({
  entryPoints: ['src/embedded.ts'],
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
  // Clean copied resources first so renamed or removed files do not linger in dist.
  await rm('dist/vendor', { recursive: true, force: true })
  await rm('dist/migrations', { recursive: true, force: true })
  await mkdir(vendor, { recursive: true })
  for (const part of ['lib', 'prebuilds', 'LICENSE']) {
    await cp(resolve(driver, part), resolve(vendor, part), { recursive: true })
  }
  await cp(resolve(storage, 'src/sqlite/migrations'), 'dist/migrations', { recursive: true })
  await build({
    entryPoints: ['src/export-api.ts', 'src/transports/http/index.ts', 'src/desktop-dispatch.ts', 'src/compose.ts', 'src/lifecycle/dispatch-wakeup.ts'],
    outdir: 'dist', outbase: 'src', platform: 'node', format: 'esm', target: 'node24',
    outExtension: { '.js': '.mjs' }, bundle: true, packages: 'external',
  })
} else {
  // Emit the Worker composition root as a standalone module for integration tests.
  await build({
    entryPoints: ['src/compose.ts'],
    outdir: 'dist',
    platform: 'node', format: 'esm', target: 'node24',
    outExtension: { '.js': '.mjs' }, bundle: true, packages: 'external',
  })
}
