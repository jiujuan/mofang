// SQLite event repository: append-only session events, source deduplication and event reads.
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { ContentEvent, LifecycleEvent, LocalTransaction } from '@mofang/platform-core/dependencies'
import { events } from './schema/events.js'
import { executions, sessions } from './schema/execution.js'
import { tasks } from './schema/tasks.js'

export function createEventsRepo(database: () => BetterSQLite3Database, markSessionEvent?: (sessionId: string) => void): LocalTransaction['events'] {
  function append(row: Parameters<LocalTransaction['events']['appendContent']>[0], event: ContentEvent | LifecycleEvent,
    source: 'adapter' | 'platform') {
    const db = database()
    // One transaction may append several events, so read the current cursor rather than the row snapshot.
    const current = db.select({ lastSequence: sessions.lastSequence }).from(sessions)
      .where(eq(sessions.id, row.session.id)).get()
    if (!current) return false
    const sequence = current.lastSequence + 1
    const inserted = db.insert(events).values({
      id: event.id, sessionId: row.session.id, executionId: row.execution.id, turnId: row.execution.turnId,
      attemptNo: row.execution.attemptNo, sequence, taskRevision: row.task.revision, eventVersion: 1,
      eventType: event.type, source,
      sourceKey: event.sourceKey, payloadJson: event.payloadJson, occurredAt: event.occurredAt, receivedAt: event.now,
    }).onConflictDoNothing({ target: [events.sessionId, events.source, events.sourceKey] }).run()
    if (inserted.changes !== 1) return false
    const cursor = db.update(sessions).set({ lastSequence: sequence })
      .where(and(eq(sessions.id, row.session.id), eq(sessions.lastSequence, current.lastSequence))).run()
    if (cursor.changes !== 1) throw new Error('Stale session sequence')
    markSessionEvent?.(row.session.id)
    return true
  }

  return {
    eventSequence(sessionId, eventId) {
      return database().select({ sequence: events.sequence }).from(events)
        .where(and(eq(events.sessionId, sessionId), eq(events.id, eventId))).get()?.sequence
    },
    eventRecords(sessionId, afterSequence, limit) {
      return database().select().from(events)
        .where(and(eq(events.sessionId, sessionId), gt(events.sequence, afterSequence)))
        .orderBy(asc(events.sequence)).limit(limit).all()
    },
    allEventRecords(sessionId) {
      return database().select().from(events)
        .where(eq(events.sessionId, sessionId)).orderBy(asc(events.sequence)).all()
    },
    appendContent(row, event) {
      return append(row, event, event.source ?? 'adapter')
    },
    appendLifecycle(row, event) {
      return append(row, event, 'platform')
    },
    diagnosticEvents(ownerId, diagnosticId) {
      return database().select({
        event: events, taskId: tasks.id, executionId: executions.id,
        turnId: executions.turnId, attemptNo: executions.attemptNo,
      }).from(events)
        .innerJoin(executions, eq(events.executionId, executions.id))
        .innerJoin(tasks, eq(executions.taskId, tasks.id))
        .where(and(
          eq(events.eventType, 'runtime.failed'), eq(tasks.ownerId, ownerId),
          sql`json_extract(${events.payloadJson}, '$.diagnostic_id') = ${diagnosticId}`,
        )).orderBy(desc(events.occurredAt)).limit(50).all()
    },
    answerPayloads(executionId) {
      return database().select({ payloadJson: events.payloadJson }).from(events)
        .where(and(eq(events.executionId, executionId), eq(events.eventType, 'assistant.answer')))
        .orderBy(asc(events.sequence)).all().map(row => row.payloadJson)
    },
  }
}
