import { resolve } from 'node:path'
import MakerZIP from '@electron-forge/maker-zip'

export default {
  packagerConfig: {
    appId: 'com.mofang.desktop',
    icon: 'src/renderer/public/mofang.ico',
    asar: true,
    prune: false,
    ignore: path => {
      if (!path) return false
      // Smoke entry and substitute Worker are built outside the packaged app.
      if (/^\/dist\/smoke(\/|$)/.test(path)) return true
      return !/^\/(dist(\/|$)|package\.json$)/.test(path)
    },
    extraResource: ['platform-host', 'worker'].map(name => resolve('.resources', name)),
  },
  makers: [new MakerZIP({})],
  hooks: {
    prePackage: async () => {
      const { cp, mkdir, rm } = await import('node:fs/promises')
      for (const name of ['platform-host', 'worker']) {
        const target = resolve('.resources', name)
        // Start from an empty target so files removed from dist never linger as orphans in the package.
        await rm(target, { recursive: true, force: true })
        await mkdir(target, { recursive: true })
        const entries = ['embedded.js', 'package.json']
        if (name === 'platform-host') entries.push('vendor', 'migrations')
        for (const entry of entries) {
          await cp(resolve('..', name, 'dist', entry), resolve(target, entry), { recursive: true })
        }
      }
    },
  },
}
