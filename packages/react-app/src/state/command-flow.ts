// Unified command-flow state machine: one idempotency key per confirmed intent, lookup-before-resend on lost
// replies, fresh request ids per attempt, in-flight locking and definite-vs-uncertain failure classification.
import {
  bindDirectoryOperation, closeWorkspaceChangesRecoveryOperation, resolveWorkspaceChangesOperation,
  setIsolationPolicyOperation, trustDirectoryOperation,
} from '@mofang/contracts/public'
import type { ApiError } from '@mofang/contracts/public'
import { describeCommandError, type CommandFailure } from '../lib/command-error.js'

// Directory commands share the idempotency and lookup-before-resend flow with other workspace commands.
export const directoryCommandOperations = [
  bindDirectoryOperation.name, trustDirectoryOperation.name, setIsolationPolicyOperation.name,
] as const
export type DirectoryCommandOperation = (typeof directoryCommandOperations)[number]

// Changeset commands use the same idempotency and lookup-before-resend flow as directory commands.
export const workspaceChangeCommandOperations = [
  resolveWorkspaceChangesOperation.name, closeWorkspaceChangesRecoveryOperation.name,
] as const
export type WorkspaceChangeCommandOperation = (typeof workspaceChangeCommandOperations)[number]

export interface CommandIntent {
  operation: string
  key: string
  requestId: string
}

export interface CommandMetadataPayload {
  request_id: string
  idempotency_key: string
}

export type CommandState<TIntent extends CommandIntent, TResult> =
  | { state: 'sending'; intent: TIntent }
  | { state: 'accepted'; intent: TIntent; result?: TResult }
  | { state: 'uncertain'; intent: TIntent; message: string; error?: ApiError }
  | { state: 'error'; intent: TIntent; message: string; error?: ApiError }

export interface CommandLookupResult<TResult> {
  found: boolean
  result?: TResult
}

export interface CommandFlowAdapter<TIntent extends CommandIntent, TResult> {
  lookup(intent: TIntent): Promise<CommandLookupResult<TResult>>
  send(intent: TIntent, metadata: CommandMetadataPayload): Promise<TResult>
  describeFailure?(failure: CommandFailure, intent: TIntent): { rejected: string; uncertain: string }
  onAccepted?(resource: string, intent: TIntent, result: TResult | undefined): void
}

export interface CommandFlowOptions<TIntent extends CommandIntent, TResult> extends CommandFlowAdapter<TIntent, TResult> {
  newRequestId?: () => string
  onPendingChange?: (resource: string, intent: TIntent | undefined) => void
  onChange?: (resource: string, state: CommandState<TIntent, TResult> | undefined) => void
  restoreMessage?: string
}

export type CommandFlow<TIntent extends CommandIntent, TResult> = ReturnType<typeof createCommandFlow<TIntent, TResult>>

export function createCommandFlow<TIntent extends CommandIntent, TResult>(options: CommandFlowOptions<TIntent, TResult>) {
  const states = new Map<string, CommandState<TIntent, TResult>>()
  const inFlight = new Set<string>()
  const listeners = new Set<() => void>()
  const newRequestId = options.newRequestId ?? (() => crypto.randomUUID())
  let lookup = options.lookup
  let send = options.send
  let describeFailure = options.describeFailure
  let onAccepted = options.onAccepted
  let revision = 0

  function notify() {
    revision += 1
    for (const listener of listeners) listener()
  }

  function set(resource: string, state: CommandState<TIntent, TResult> | undefined) {
    if (state === undefined) states.delete(resource)
    else states.set(resource, state)
    options.onChange?.(resource, state)
    notify()
  }

  function messages(failure: CommandFailure, intent: TIntent) {
    return describeFailure?.(failure, intent) ?? {
      rejected: '操作未受理。' + failure.message,
      uncertain: failure.message,
    }
  }

  async function execute(
    resource: string,
    intent: TIntent,
    execution: { reconcile?: boolean } = {},
  ): Promise<CommandState<TIntent, TResult> | undefined> {
    if (inFlight.has(resource)) return states.get(resource)
    inFlight.add(resource)
    const reconcile = !!execution.reconcile
    // Persist the intent before the first await so a remount during the request can still reconcile the original key.
    options.onPendingChange?.(resource, intent)
    let active = intent
    let checking = reconcile
    set(resource, { state: 'sending', intent: active })
    try {
      let result: TResult | undefined
      if (checking) {
        const looked = await lookup(active)
        checking = false
        if (looked.found) {
          result = looked.result
          const accepted: CommandState<TIntent, TResult> = {
            state: 'accepted', intent: active, ...(result !== undefined ? { result } : {}),
          }
          set(resource, accepted)
          options.onPendingChange?.(resource, undefined)
          onAccepted?.(resource, active, result)
          return accepted
        }
        // A verified miss keeps the original key and only advances the request id.
        active = { ...active, requestId: newRequestId() }
        set(resource, { state: 'sending', intent: active })
      }
      result = await send(active, {
        request_id: active.requestId, idempotency_key: active.key,
      })
      const accepted: CommandState<TIntent, TResult> = {
        state: 'accepted', intent: active, ...(result !== undefined ? { result } : {}),
      }
      set(resource, accepted)
      options.onPendingChange?.(resource, undefined)
      onAccepted?.(resource, active, result)
      return accepted
    } catch (error) {
      const failure = describeCommandError(error, { checking })
      const text = messages(failure, active)
      if (failure.uncertain) {
        const state: CommandState<TIntent, TResult> = {
          state: 'uncertain', intent: active, message: text.uncertain,
          ...(failure.error ? { error: failure.error } : {}),
        }
        set(resource, state)
        return state
      }
      const state: CommandState<TIntent, TResult> = {
        state: 'error', intent: active, message: text.rejected,
        ...(failure.error ? { error: failure.error } : {}),
      }
      set(resource, state)
      // A definite rejection ends the unresolved intent; the next user confirmation starts with a new key.
      options.onPendingChange?.(resource, undefined)
      return state
    } finally {
      inFlight.delete(resource)
    }
  }

  return {
    stateOf: (resource: string) => states.get(resource),
    entries: () => [...states.entries()],
    version: () => revision,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    restore(resource: string, intent: TIntent, message?: string) {
      if (states.has(resource)) return
      set(resource, {
        state: 'uncertain', intent,
        message: message ?? options.restoreMessage ?? '请求结果待核对，请核对后再试。',
      })
    },
    execute,
    reconcile(resource: string) {
      const current = states.get(resource)
      if (!current || current.state !== 'uncertain') return Promise.resolve(undefined)
      return execute(resource, current.intent, { reconcile: true })
    },
    clear(resource: string) {
      set(resource, undefined)
    },
    // Rebinds the transport adapter without recreating the flow, so in-flight locks and states survive re-renders.
    bind(adapter: CommandFlowAdapter<TIntent, TResult>) {
      lookup = adapter.lookup
      send = adapter.send
      describeFailure = adapter.describeFailure
      onAccepted = adapter.onAccepted
    },
  }
}
