// Platform injection boundary: the app root provides the platform client and host file capability once; hooks read them
// from context instead of threading props through every feature component.
import { createContext, useContext, type ReactNode } from 'react'
import type { DirectoryHost, HostFiles, PlatformClient } from '@mofang/client'

interface PlatformContextValue {
  client: PlatformClient
  files: HostFiles
  directories?: DirectoryHost | undefined
}

const PlatformContext = createContext<PlatformContextValue | undefined>(undefined)

export function PlatformProvider({ client, files, directories, children }: PlatformContextValue & { children: ReactNode }) {
  return <PlatformContext.Provider value={{ client, files, directories }}>{children}</PlatformContext.Provider>
}

function usePlatformContext(): PlatformContextValue {
  const value = useContext(PlatformContext)
  if (!value) throw new Error('PlatformProvider is missing')
  return value
}

export function usePlatformClient(): PlatformClient {
  return usePlatformContext().client
}

export function useHostFiles(): HostFiles {
  return usePlatformContext().files
}

export function useDirectoryHost(): DirectoryHost | undefined {
  return usePlatformContext().directories
}
