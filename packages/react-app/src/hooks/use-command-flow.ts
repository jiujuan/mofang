// React adapter for the command flow: the flow instance survives re-renders and rebinds to the latest adapter after
// render; only unresolved intents are persisted in the account-scoped session store so a role remount can reconcile.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createCommandFlow, type CommandFlowAdapter, type CommandIntent } from '../state/command-flow.js'
import { useSessionState } from '../state/session-store.js'

export function useCommandFlow<TIntent extends CommandIntent, TResult>(
  storageKey: string,
  adapter: CommandFlowAdapter<TIntent, TResult>,
  options: { restoreMessage?: string } = {},
) {
  const [pending, setPending] = useSessionState<Record<string, TIntent>>(storageKey, {})
  const initialPending = useRef(pending)
  const { restoreMessage } = options
  const [flow] = useState(() => createCommandFlow<TIntent, TResult>({
    lookup: adapter.lookup,
    send: adapter.send,
    ...(adapter.describeFailure ? { describeFailure: adapter.describeFailure } : {}),
    ...(adapter.onAccepted ? { onAccepted: adapter.onAccepted } : {}),
    onPendingChange: (resource, intent) => {
      setPending(current => {
        const next = { ...current }
        if (intent) next[resource] = intent
        else delete next[resource]
        return next
      })
    },
    ...(restoreMessage ? { restoreMessage } : {}),
  }))

  useEffect(() => { flow.bind(adapter) })
  useEffect(() => {
    for (const [resource, intent] of Object.entries(initialPending.current)) flow.restore(resource, intent)
  }, [flow])

  useSyncExternalStore(flow.subscribe, flow.version, flow.version)
  return flow
}
