import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@mofang/react-app'
import type { DesktopBridge } from '../bridge/public-api.js'
import { createDesktopClient } from './desktop-client.js'

declare global {
  interface Window { desktop: DesktopBridge }
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing workbench mount point')
const client = createDesktopClient(window.desktop)

createRoot(root).render(
  <StrictMode><App client={client} files={client} directories={client} /></StrictMode>,
)
