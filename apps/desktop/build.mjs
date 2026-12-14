import { build } from 'esbuild'

for (const name of ['main', 'preload']) {
  await build({
    entryPoints: [`src/${name}/index.ts`],
    outfile: `dist/${name}/index.cjs`,
    platform: 'node', format: 'cjs', target: 'node24', bundle: true,
    external: ['electron'],
  })
}
