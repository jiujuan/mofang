// Per-execution workspace directory repository port: baseline reference and isolated turn roots.
export type TurnWorkspaceStatus = 'preparing' | 'prepared' | 'sealed' | 'restored' | 'failed' | 'unknown' | 'cleaned'

/** Statuses in which a turn workspace no longer blocks the next turn, apply or cleanup. */
const settledTurnWorkspaceStatuses: ReadonlySet<TurnWorkspaceStatus> = new Set(['sealed', 'restored', 'cleaned'])

/** Reports whether a turn workspace reached a settled status; failed and unknown stay unsettled on purpose. */
export function isSettledTurnWorkspaceStatus(status: TurnWorkspaceStatus): boolean {
  return settledTurnWorkspaceStatuses.has(status)
}

export interface TurnWorkspaceRecord {
  executionId: string
  taskId: string
  turnId: string
  baselineRef: string
  workRoot: string
  executionRoot: string
  inputsRoot: string
  outputRoot: string
  accessMode: 'read_only' | 'workspace_write'
  status: TurnWorkspaceStatus
  sealedRef: string | null
  sealedDigest: string | null
  errorCode: string | null
  createdAt: number
  updatedAt: number
  settledAt: number | null
}

export interface TurnWorkspaceRepo {
  find(executionId: string): TurnWorkspaceRecord | undefined
  add(record: TurnWorkspaceRecord): void
  update(
    executionId: string,
    patch: Partial<Omit<TurnWorkspaceRecord, 'executionId' | 'taskId' | 'turnId' | 'createdAt'>>,
  ): TurnWorkspaceRecord | undefined
  listByTask(taskId: string): TurnWorkspaceRecord[]
}
