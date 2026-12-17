import { PlatformError, type LocalSession, type ResultDelivery } from '@mofang/platform-core'
import type { desktopConsumeArtifactTicket, desktopIssueArtifactTicket } from '@mofang/contracts/internal'
import type { OperationInput } from '@mofang/contracts/public'

type Issue = OperationInput<typeof desktopIssueArtifactTicket>
type Consume = OperationInput<typeof desktopConsumeArtifactTicket>

export function createArtifactTickets(delivery: Pick<ResultDelivery, 'authorizeArtifact' | 'readArtifact' | 'previewArtifact'>,
  clock: () => number, newId: () => string) {
  const tickets = new Map<string, { input: Issue; session: LocalSession; expiresAt: number }>()
  return {
    issue(session: LocalSession, input: Issue) {
      delivery.authorizeArtifact(session, input.artifact_id)
      const now = clock()
      for (const [key, ticket] of tickets) {
        if (ticket.expiresAt <= now) tickets.delete(key)
      }
      if (tickets.size >= 128) throw new PlatformError('ARTIFACT_TICKET_INVALID')
      const ticket = newId()
      const expiresAt = now + 15_000
      tickets.set(ticket, { input, session, expiresAt })
      return { ticket, expires_at: new Date(expiresAt).toISOString() }
    },
    consume(session: LocalSession, input: Consume) {
      const permit = tickets.get(input.ticket)
      if (!permit || permit.expiresAt <= clock() || permit.input.action !== input.action ||
          permit.input.window_id !== input.window_id || permit.input.artifact_id !== input.artifact_id ||
          permit.session.instanceId !== session.instanceId || permit.session.actorId !== session.actorId ||
          permit.session.credentialRef !== session.credentialRef || permit.session.authVersion !== session.authVersion ||
          permit.session.securityEpoch !== session.securityEpoch) {
        throw new PlatformError('ARTIFACT_TICKET_INVALID')
      }
      tickets.delete(input.ticket)
      return input.action === 'preview'
        ? delivery.previewArtifact(session, input.artifact_id)
        : delivery.readArtifact(session, input.artifact_id)
    },
  }
}
