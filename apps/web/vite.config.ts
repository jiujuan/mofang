import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))

export default defineConfig({
  root: here('./src/renderer/'),
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': here('../../packages/react-app/src/') },
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: { include: ['@mofang/contracts > zod/v4'] },
  server: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { outDir: here('./dist/renderer/'), emptyOutDir: true },
})
