// Application root: installs the query client, platform context and global error boundary before the shell.
import { useState } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import type { DirectoryHost, HostFiles, PlatformClient } from '@mofang/client'
import { createQueryClient } from '../state/query-client.js'
import { PlatformProvider } from '../state/platform-context.js'
import { AppErrorBoundary } from './app-error-boundary.js'
import { WorkbenchShell } from './workbench-shell.js'

export interface AppProps {
  client: PlatformClient
  files: HostFiles
  directories?: DirectoryHost | undefined
  initialAdminSection?: string | undefined
  initialApprovalId?: string | undefined
}

export function App({ client, files, directories, initialAdminSection, initialApprovalId }: AppProps) {
  const [queries] = useState(createQueryClient)
  return (
    <QueryClientProvider client={queries}>
      <PlatformProvider client={client} files={files} directories={directories}>
        <AppErrorBoundary>
          <WorkbenchShell initialAdminSection={initialAdminSection} initialApprovalId={initialApprovalId} />
        </AppErrorBoundary>
      </PlatformProvider>
    </QueryClientProvider>
  )
}
