// Bounded in-memory artifact ticket store. Policy (limits, expiry windows, session binding) lives in platform-core.
import type { ArtifactTicketRecord, ArtifactTicketStore } from '@mofang/platform-core/dependencies'

export function createArtifactTicketStore<Record extends ArtifactTicketRecord = ArtifactTicketRecord>(): ArtifactTicketStore<Record> {
  const tickets = new Map<string, Record>()
  return {
    prune(now: number) {
      for (const [key, ticket] of tickets) {
        if (ticket.expiresAt <= now) tickets.delete(key)
      }
    },
    size: () => tickets.size,
    get: ticket => tickets.get(ticket),
    set(ticket, record) { tickets.set(ticket, record) },
    delete(ticket) { tickets.delete(ticket) },
  }
}
