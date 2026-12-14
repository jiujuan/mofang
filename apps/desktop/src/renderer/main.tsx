import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@mofang/react-app'
import type { DesktopBridge } from '../bridge/public-api.js'

declare global {
  interface Window { desktop: DesktopBridge }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><App client={window.desktop} /></StrictMode>,
)
