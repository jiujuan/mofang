// Account-scoped session store: drafts and unresolved command intents live above the workbench remount boundary so a
// role switch clears role-scoped view state without dropping the user's unsent input or idempotency keys.
import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react'

export interface SessionStore {
  read(key: string): unknown
  write(key: string, value: unknown): void
  ensure(key: string, value: unknown): void
  subscribe(listener: () => void): () => void
}

export function createSessionStore(): SessionStore {
  const values = new Map<string, unknown>()
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of listeners) listener() }
  return {
    read: key => values.get(key),
    write(key, value) {
      values.set(key, value)
      notify()
    },
    ensure(key, value) {
      if (!values.has(key)) values.set(key, value)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

const SessionContext = createContext<SessionStore | undefined>(undefined)

export function SessionProvider({ store, children }: { store: SessionStore; children: ReactNode }) {
  return <SessionContext.Provider value={store}>{children}</SessionContext.Provider>
}

function useSessionStore(): SessionStore {
  const store = useContext(SessionContext)
  if (!store) throw new Error('SessionProvider is missing')
  return store
}

export function useSessionState<T>(key: string, initial: T): [T, (next: T | ((previous: T) => T)) => void] {
  const store = useSessionStore()
  const initialRef = useRef(initial)
  useEffect(() => { store.ensure(key, initialRef.current) }, [store, key])
  const current = () => (store.read(key) === undefined ? initialRef.current : store.read(key)) as T
  const value = useSyncExternalStore(store.subscribe, current, () => initialRef.current)
  const setValue = useCallback((next: T | ((previous: T) => T)) => {
    const read = store.read(key)
    const previous = (read === undefined ? initialRef.current : read) as T
    store.write(key, typeof next === 'function' ? (next as (previous: T) => T)(previous) : next)
  }, [store, key])
  return [value, setValue]
}
