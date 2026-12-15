import type {
  agentRunSummaryOperation, cancelTaskOperation, CommandMetadata, continueTaskOperation, createWorkspaceOperation, getCapabilitiesOperation,
  getTaskOperation, inspectTaskOperation, listAgentsOperation, listDeliveriesOperation, listTasksOperation, recentTasksOperation,
  listWorkspacesOperation, lookupRequestOperation, Operation, OperationInput, OperationOutput, PlatformStatus,
  renameWorkspaceOperation, sessionEventsOperation, sessionMessagesOperation, SessionFrame, SessionWatch,
  submitTaskOperation, taskTimelineOperation, uploadInputsOperation,
} from '@mofang/contracts/public'

type Query<T extends Operation> = (input: OperationInput<T>) => Promise<OperationOutput<T>>
type Command<T extends Operation> = (input: OperationInput<T>, metadata: CommandMetadata) => Promise<OperationOutput<T>>

export interface PlatformClient {
  getStatus(): Promise<PlatformStatus>
  getCapabilities(): Promise<OperationOutput<typeof getCapabilitiesOperation>>
  listWorkspaces: Query<typeof listWorkspacesOperation>
  createWorkspace: Command<typeof createWorkspaceOperation>
  renameWorkspace: Command<typeof renameWorkspaceOperation>
  uploadInputs: Command<typeof uploadInputsOperation>
  listAgents: Query<typeof listAgentsOperation>
  getAgentRunSummary: Query<typeof agentRunSummaryOperation>
  submitTask: Command<typeof submitTaskOperation>
  continueTask: Command<typeof continueTaskOperation>
  listTasks: Query<typeof listTasksOperation>
  listRecentTasks: Query<typeof recentTasksOperation>
  getTask: Query<typeof getTaskOperation>
  cancelTask: Command<typeof cancelTaskOperation>
  inspectTask: Query<typeof inspectTaskOperation>
  lookupRequest: Query<typeof lookupRequestOperation>
  listSessionEvents: Query<typeof sessionEventsOperation>
  listSessionMessages: Query<typeof sessionMessagesOperation>
  taskTimeline: Query<typeof taskTimelineOperation>
  watchSession(input: SessionWatch, onFrame: (frame: SessionFrame) => void): () => void
  listDeliveries: Query<typeof listDeliveriesOperation>
}

export type { HostFiles } from './host-files.js'
export { createSessionWatcher, type SessionChangeSubscribe } from './subscriptions/session-events.js'
