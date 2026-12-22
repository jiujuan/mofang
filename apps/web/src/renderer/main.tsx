// Browser entry: mounts the shared React workbench with same-origin HTTP and directory host adapters.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createBrowserHostFiles, createHttpDirectoryHost, createHttpPlatformClient } from '@mofang/client'
import { App } from '@mofang/react-app'

const root = document.getElementById('root')
if (!root) throw new Error('Missing workbench mount point')
const client = createHttpPlatformClient()
const files = createBrowserHostFiles()
const directories = createHttpDirectoryHost()

createRoot(root).render(
  <StrictMode><App client={client} files={files} directories={directories} /></StrictMode>,
)
