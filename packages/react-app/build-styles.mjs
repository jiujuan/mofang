import { cp } from 'node:fs/promises'

await cp('src/styles', 'dist/styles', { recursive: true })
