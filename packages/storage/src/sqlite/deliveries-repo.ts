import { and, eq, inArray, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { artifactSchema, deliverySummarySchema } from '@mofang/contracts/public'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { artifacts, deliveryAttempts, deliveryItems } from './schema/delivery.js'
import { events } from './schema/events.js'
import { receipts } from './schema/execution.js'
import { tasks } from './schema/tasks.js'

export function createDeliveriesRepo(database: () => BetterSQLite3Database): LocalTransaction['deliveries'] {
  function updateItem(id: string, status: string, reasonCode: string | null) {
    database().update(deliveryItems).set({ status, reasonCode, revision: sql`${deliveryItems.revision} + 1` })
      .where(eq(deliveryItems.id, id)).run()
  }

  return {
    items(row) {
      const db = database()
      const items = db.select().from(deliveryItems).where(eq(deliveryItems.taskId, row.task.id)).all()
      const attempts = db.select({ id: deliveryAttempts.id, itemId: deliveryAttempts.itemId }).from(deliveryAttempts)
        .where(and(eq(deliveryAttempts.executionId, row.execution.id), eq(deliveryAttempts.attemptNo, 1))).all()
      const objects = db.select().from(artifacts).where(eq(artifacts.executionId, row.execution.id)).all()
      return items.map(item => {
        const entries = objects.filter(file => file.itemId === item.id).map(file => artifactSchema.parse({
          artifact_id: file.id, name: file.name, media_type: file.mediaType, sha256: file.sha256, size_bytes: file.sizeBytes,
          availability: file.availability, expires_at: file.expiresAt === null ? null : new Date(file.expiresAt).toISOString(),
          source_event_id: file.sourceEventId, agent_version_id: row.task.agentVersionId,
        }))
        const interruptedHandoff = item.status === 'pending' && row.execution.failurePhase === 'delivery'
        return {
          ...deliverySummarySchema.parse({ key: item.itemKey, required: item.required,
            status: interruptedHandoff ? 'transfer_failed' : item.status }),
          item_id: item.id, last_attempt_id: attempts.find(attempt => attempt.itemId === item.id)?.id ?? null,
          reason_code: interruptedHandoff ? row.execution.errorCode : item.reasonCode, artifacts: entries,
          allowed_actions: entries.some(file => file.availability === 'available') ? ['preview', 'save_as'] : [],
        }
      })
    },
    source(row) {
      const digest = sql<string | null>`json_extract(${receipts.evidenceJson}, '$.candidate_sha256')`
      const result = database().select({
        executionId: events.executionId, sourceEventId: events.id, sha256: digest,
      }).from(events)
        .innerJoin(receipts, and(eq(receipts.executionId, events.executionId),
          eq(receipts.commandId, row.start.id), eq(receipts.generation, row.start.generation ?? ''),
          sql`json_extract(${receipts.evidenceJson}, '$.source_event_id') = ${events.id}`,
          sql`json_extract(${receipts.evidenceJson}, '$.evidence') = 'settled_with_final_answer'`,
          sql`json_extract(${receipts.evidenceJson}, '$.outcome') = 'normal'`))
        .where(and(eq(events.id, row.eventId), eq(events.sessionId, row.session.id), eq(events.executionId, row.execution.id),
          eq(events.eventType, 'runtime.finished'), sql`json_extract(${events.payloadJson}, '$.outcome') = 'normal'`)).get()
      return result?.sha256 && /^[a-f0-9]{64}$/.test(result.sha256) ? { ...result, sha256: result.sha256 } : undefined
    },
    attempt(executionId) {
      return database().select().from(deliveryAttempts)
        .where(and(eq(deliveryAttempts.executionId, executionId), eq(deliveryAttempts.attemptNo, 1),
          inArray(deliveryAttempts.status, ['queued', 'uploading']))).get()
    },
    begin(attempt) {
      database().insert(deliveryAttempts).values({
        ...attempt, sourceFileId: attempt.itemId, sourceRef: attempt.executionId + '-' + attempt.sha256 + '.candidate',
        attemptNo: 1, triggerKind: 'initial', status: 'uploading',
      }).run()
      updateItem(attempt.itemId, 'transferring', null)
    },
    verify(attempt, { id, now, sizeBytes }) {
      const db = database()
      db.insert(artifacts).values({
        id, attemptId: attempt.id, executionId: attempt.executionId, itemId: attempt.itemId, sourceFileId: attempt.itemId,
        sourceEventId: attempt.sourceEventId, sha256: attempt.sha256, name: 'result.md', mediaType: 'text/markdown',
        sizeBytes, objectRef: attempt.executionId + '/result.md', validationJson: '{"utf8":true,"digest_verified":true}',
        availability: 'available', registeredAt: now,
      }).run()
      db.update(deliveryAttempts).set({ status: 'verified', finishedAt: now }).where(eq(deliveryAttempts.id, attempt.id)).run()
      updateItem(attempt.itemId, 'verified', null)
    },
    fail(attempt, failure, now) {
      database().update(deliveryAttempts).set({ status: 'failed', errorCode: failure.reason, finishedAt: now })
        .where(eq(deliveryAttempts.id, attempt.id)).run()
      updateItem(attempt.itemId, failure.status, failure.reason)
    },
    failUnstaged(taskId, failure) {
      database().update(deliveryItems).set({ status: failure.status, reasonCode: failure.reason,
        revision: sql`${deliveryItems.revision} + 1` }).where(eq(deliveryItems.taskId, taskId)).run()
    },
    findOwned(actorId, artifactId) {
      return database().select({
        id: artifacts.id, executionId: artifacts.executionId, sha256: artifacts.sha256, sourceEventId: artifacts.sourceEventId,
        workspaceId: tasks.workspaceId, sizeBytes: artifacts.sizeBytes, objectRef: artifacts.objectRef,
        availability: artifacts.availability, expiresAt: artifacts.expiresAt,
      }).from(artifacts)
        .innerJoin(deliveryAttempts, and(eq(deliveryAttempts.id, artifacts.attemptId), eq(deliveryAttempts.status, 'verified')))
        .innerJoin(tasks, eq(tasks.id, deliveryAttempts.taskId))
        .where(and(eq(artifacts.id, artifactId), eq(tasks.ownerId, actorId), eq(tasks.result, 'delivered'))).get()
    },
    markUnavailable(artifactId) {
      database().update(artifacts).set({ availability: 'unavailable' })
        .where(and(eq(artifacts.id, artifactId), eq(artifacts.availability, 'available'))).run()
    },
  }
}
