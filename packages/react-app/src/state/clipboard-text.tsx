// In-app clipboard state: remembers the last text copied inside the app so the composer can paste it on right click.
// Copy writes the host clipboard first and only updates state on success, so failure is never reported as copied.
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'
import { useHostFiles } from './platform-context.js'

interface ClipboardTextValue {
  copiedText: string
  copy(text: string): Promise<void>
}

const ClipboardTextContext = createContext<ClipboardTextValue | undefined>(undefined)

export function ClipboardTextProvider({ children }: { children: ReactNode }) {
  const files = useHostFiles()
  const [copiedText, setCopiedText] = useState('')
  const copy = useCallback(async (text: string) => {
    if (!text) return
    await files.copyText(text)
    setCopiedText(text)
  }, [files])
  return (
    <ClipboardTextContext.Provider value={{ copiedText, copy }}>
      {children}
    </ClipboardTextContext.Provider>
  )
}

export function useClipboardText(): ClipboardTextValue {
  const value = useContext(ClipboardTextContext)
  if (!value) throw new Error('ClipboardTextProvider is missing')
  return value
}
