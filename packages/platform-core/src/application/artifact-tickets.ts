// Artifact ticket policy: short-lived, single-use permits bound to one session and window action.
import { PlatformError } from '../kernel/errors.js'
import type { LocalSession } from '../identity/local-identity.js'
import type { ResultDelivery } from './delivery-operations.js'
import type { ArtifactTicketStore } from '../delivery/artifact-ticket-store.js'
import type { OperationInput, OperationOutput } from '@mofang/contracts/public'
import type { desktopConsumeArtifactTicket, desktopIssueArtifactTicket } from '@mofang/contracts/internal'

type Issue = OperationInput<typeof desktopIssueArtifactTicket>
type Consume = OperationInput<typeof desktopConsumeArtifactTicket>

export interface ArtifactTicketEntry {
  expiresAt: number
  input: Issue
  session: LocalSession
}

export interface ArtifactTickets {
  issue(session: LocalSession, input: Issue): OperationOutput<typeof desktopIssueArtifactTicket>
  consume(session: LocalSession, input: Consume): OperationOutput<typeof desktopConsumeArtifactTicket>
}

export interface ArtifactTicketDeps {
  clock(): number
  newId(): string
  store: ArtifactTicketStore<ArtifactTicketEntry>
}

export function createArtifactTickets(
  delivery: Pick<ResultDelivery, 'authorizeArtifact' | 'readArtifact' | 'previewArtifact'>,
  { clock, newId, store }: ArtifactTicketDeps,
): ArtifactTickets {
  return {
    issue(session: LocalSession, input: Issue) {
      delivery.authorizeArtifact(session, input.artifact_id)
      const now = clock()
      store.prune(now)
      if (store.size() >= 128) throw new PlatformError('ARTIFACT_TICKET_INVALID')
      const ticket = newId()
      const expiresAt = now + 15_000
      store.set(ticket, { input, session, expiresAt })
      return { ticket, expires_at: new Date(expiresAt).toISOString() }
    },
    consume(session: LocalSession, input: Consume) {
      const permit = store.get(input.ticket)
      if (!permit || permit.expiresAt <= clock() || permit.input.action !== input.action ||
          permit.input.window_id !== input.window_id || permit.input.artifact_id !== input.artifact_id ||
          permit.session.instanceId !== session.instanceId || permit.session.actorId !== session.actorId ||
          permit.session.credentialRef !== session.credentialRef || permit.session.authVersion !== session.authVersion ||
          permit.session.securityEpoch !== session.securityEpoch) {
        throw new PlatformError('ARTIFACT_TICKET_INVALID')
      }
      store.delete(input.ticket)
      return input.action === 'preview'
        ? delivery.previewArtifact(session, input.artifact_id)
        : delivery.readArtifact(session, input.artifact_id)
    },
  }
}
