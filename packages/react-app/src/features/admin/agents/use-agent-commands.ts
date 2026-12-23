// Agent center command adapters over the shared command flow. Agent commands are server-idempotent by key but
// are not registered in requests.lookup, so reconciliation replays the original key after a verified miss.
import { usePlatformClient } from '../../../state/platform-context.js'
import { useCommandFlow } from '../../../hooks/use-command-flow.js'
import type { CommandIntent, CommandState } from '../../../state/command-flow.js'
import type {
  AgentDraft, AgentRelease, DiscardAgentDraftInput, PublishAgentInput, RuntimeProfileDraft,
  SaveAgentDraftInput, SaveRuntimeProfileResult, AgentStatusResult,
} from '@mofang/contracts/public'
import { describeAgentCommandFailure } from './agent-errors.js'
import { useInvalidateAgentQueries } from './use-agent-queries.js'

export interface AgentDiscardResult {
  readonly agent_id: string
  readonly draft_id: string
  readonly discarded: true
}

export type AgentEditorCommand =
  | { readonly kind: 'saveDraft'; readonly input: SaveAgentDraftInput }
  | { readonly kind: 'publishAgent'; readonly input: PublishAgentInput }
  | { readonly kind: 'discardDraft'; readonly input: DiscardAgentDraftInput }
  | { readonly kind: 'saveRuntimeProfile'; readonly input: RuntimeProfileDraft }

export interface AgentEditorIntent extends CommandIntent {
  readonly command: AgentEditorCommand
}

export type AgentEditorCommandResult = AgentDraft | AgentRelease | AgentDiscardResult | SaveRuntimeProfileResult

export const agentEditorResources = {
  saveDraft: (scope: string) => `editor:${scope}:draft-save`,
  publish: (scope: string) => `editor:${scope}:publish`,
  discard: (scope: string) => `editor:${scope}:discard`,
  profile: (scope: string) => `editor:${scope}:profile`,
} as const

export function agentEditorOperationName(kind: AgentEditorCommand['kind']): string {
  switch (kind) {
    case 'saveDraft': return 'agents.saveDraft'
    case 'publishAgent': return 'agents.publish'
    case 'discardDraft': return 'agents.discardDraft'
    case 'saveRuntimeProfile': return 'agents.saveRuntimeProfile'
  }
}

export function createEditorIntent(command: AgentEditorCommand): AgentEditorIntent {
  return {
    operation: agentEditorOperationName(command.kind),
    key: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    command,
  }
}

export function useAgentEditorCommands() {
  const client = usePlatformClient()
  const flow = useCommandFlow<AgentEditorIntent, AgentEditorCommandResult>('admin-agents:editor-commands', {
    lookup: async () => ({ found: false }),
    send: (intent, metadata) => {
      const { command } = intent
      switch (command.kind) {
        case 'saveDraft': return client.saveDraft(command.input, metadata)
        case 'publishAgent': return client.publishAgent(command.input, metadata)
        case 'discardDraft': return client.discardDraft(command.input, metadata)
        case 'saveRuntimeProfile': return client.saveRuntimeProfile(command.input, metadata)
      }
    },
    describeFailure: describeAgentCommandFailure,
  })
  return {
    stateOf: flow.stateOf,
    run: (resource: string, command: AgentEditorCommand): Promise<CommandState<AgentEditorIntent, AgentEditorCommandResult> | undefined> =>
      flow.execute(resource, createEditorIntent(command)),
    reconcile: (resource: string) => flow.reconcile(resource),
    clear: (resource: string) => flow.clear(resource),
  }
}

export interface AgentLifecycleIntent extends CommandIntent {
  readonly action: 'disable' | 'enable'
  readonly input: { readonly agent_id: string; readonly expected_revision: number }
}

export function lifecycleResource(agentId: string): string {
  return `lifecycle:${agentId}`
}

export function createLifecycleIntent(action: 'disable' | 'enable', agentId: string, revision: number): AgentLifecycleIntent {
  return {
    operation: action === 'disable' ? 'agents.disable' : 'agents.enable',
    key: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
    action,
    input: { agent_id: agentId, expected_revision: revision },
  }
}

export function useAgentLifecycleCommands() {
  const client = usePlatformClient()
  const invalidate = useInvalidateAgentQueries()
  const flow = useCommandFlow<AgentLifecycleIntent, AgentStatusResult>('admin-agents:lifecycle-commands', {
    lookup: async () => ({ found: false }),
    send: (intent, metadata) => intent.action === 'disable'
      ? client.disableAgent(intent.input, metadata)
      : client.enableAgent(intent.input, metadata),
    describeFailure: describeAgentCommandFailure,
    onAccepted: () => { void invalidate() },
  })
  return {
    stateOf: flow.stateOf,
    run: (action: 'disable' | 'enable', agentId: string, revision: number) =>
      flow.execute(lifecycleResource(agentId), createLifecycleIntent(action, agentId, revision)),
    reconcile: (agentId: string) => flow.reconcile(lifecycleResource(agentId)),
  }
}
