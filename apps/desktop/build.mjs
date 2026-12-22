import { build } from 'esbuild'

for (const name of ['main', 'preload']) {
  await build({
    entryPoints: [`src/${name}/index.ts`],
    outfile: `dist/${name}/index.cjs`,
    platform: 'node', format: 'cjs', target: 'node24', bundle: true,
    external: ['electron'],
  })
}

// Standalone ESM copies for integration tests, which import desktop modules through package entries.
const libEntries = [
  'src/main/artifact-access.ts', 'src/main/directory-host.ts', 'src/main/host-rpc.ts', 'src/main/input-upload.ts',
  'src/main/local-credential.ts', 'src/main/trusted-frame.ts',
  'src/renderer/desktop-client.ts', 'src/bridge/public-api.ts',
]
await build({
  entryPoints: libEntries,
  outdir: 'dist/lib', outbase: 'src',
  platform: 'node', format: 'esm', target: 'node24', bundle: false,
})
