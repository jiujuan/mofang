// Domain-facing port for persisting a normal turn's sealed manifest as a replayable changeset.
import type { WorkspaceChangesetRecord } from '../dependencies.js'

export interface WorkspaceChangeSealing {
  recordSealed(input: {
    executionId: string
    manifestRef: string
    manifestDigest: string
    summary: { added: number; modified: number; deleted: number; total: number }
  }): Promise<WorkspaceChangesetRecord | undefined>
}
