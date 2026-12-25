// SQLite execution repository: execution state transitions, commands, receipts and retry sources.
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { deliveryItems } from './schema/delivery.js'
import { events } from './schema/events.js'
import { commands, executions, receipts, sessions, snapshots, turns } from './schema/execution.js'
import { tasks } from './schema/tasks.js'
import { createLeasesRepo } from './leases-repo.js'

export function createExecutionsRepo(
  database: () => BetterSQLite3Database,
  markSessionEvent?: (sessionId: string) => void,
  markDispatchWake?: () => void,
): LocalTransaction['executions'] {
  return {
    change(plan) {
      const db = database()
      const changed = db.update(executions).set(plan.execution).where(and(
        eq(executions.id, plan.executionId),
        eq(executions.revision, plan.expected.executionRevision),
        eq(executions.state, plan.expected.executionState),
      )).run()
      if (plan.startCommand) {
        const command = db.update(commands).set({
          phase: plan.startCommand.phase, revision: plan.startCommand.revision,
          generation: plan.startCommand.generation, sentAt: plan.startCommand.sentAt,
        }).where(and(
          eq(commands.id, plan.startCommand.id), eq(commands.phase, plan.startCommand.expectedPhase),
        )).run()
        if (command.changes !== 1) throw new Error('Stale dispatch command')
      }
      if (plan.interruptCommand) {
        db.insert(commands).values(plan.interruptCommand).run()
      }
      const projection = db.update(tasks).set(plan.task)
        .where(and(eq(tasks.id, plan.taskId), eq(tasks.revision, plan.expected.taskRevision))).run()
      const turnProjection = db.update(turns).set({ status: plan.turnStatus })
        .where(and(eq(turns.id, plan.turnId), plan.turnOnlyLatestAttempt
          ? sql`${plan.attemptNo} = (select max(attempt_history.attempt_no) from executions attempt_history
            where attempt_history.turn_id = ${plan.turnId})`
          : undefined)).run()
      const cursor = db.update(sessions).set({ lastSequence: plan.session.lastSequence })
        .where(and(eq(sessions.id, plan.sessionId), eq(sessions.lastSequence, plan.expected.sessionLastSequence))).run()
      if ([changed, projection, turnProjection, cursor].some(write => write.changes !== 1)) {
        throw new Error('Stale task transition')
      }
      if (plan.releaseLease) createLeasesRepo(database, markDispatchWake).release(plan.executionId, plan.now)
      if (plan.environmentSnapshot) {
        db.insert(snapshots).values(plan.environmentSnapshot).run()
      }
      db.insert(events).values(plan.event).run()
      markSessionEvent?.(plan.sessionId)
      // State changes and released leases can unblock queued executions.
      markDispatchWake?.()
    },
    interrupt(executionId) {
      return database().select().from(commands).where(and(eq(commands.executionId, executionId), eq(commands.kind, 'interrupt'))).get()
    },
    markCommand(id, phase, previous, sent) {
      return database().update(commands).set({
        phase, ...(sent ? { generation: sent.generation, sentAt: sent.now } : {}),
      }).where(and(eq(commands.id, id), eq(commands.phase, previous))).run().changes === 1
    },
    recordReceipt(receipt) {
      return database().insert(receipts).values(receipt).onConflictDoNothing({
        target: [receipts.generation, receipts.executionId, receipts.sourceKey],
      }).run().changes === 1
    },
    retrySources(executionId) {
      const db = database()
      const fixed = db.select({
        kind: snapshots.kind, sequence: snapshots.sequence, schemaVersion: snapshots.schemaVersion,
        contentJson: snapshots.contentJson, digest: snapshots.digest,
      }).from(snapshots).where(eq(snapshots.executionId, executionId))
        .orderBy(asc(snapshots.kind), asc(snapshots.sequence)).all()
      // Reuse the latest environment snapshot (cooldown rows are environment snapshots too).
      const environment = fixed.filter(snapshot => snapshot.kind === 'environment').at(-1)
      const picked = fixed.filter(snapshot =>
        (snapshot.kind === 'environment' ? snapshot === environment : snapshot.sequence === 1))
      const manifest = db.select({
        itemKey: deliveryItems.itemKey, required: deliveryItems.required, ruleJson: deliveryItems.ruleJson,
      }).from(deliveryItems).where(eq(deliveryItems.executionId, executionId))
        .orderBy(asc(deliveryItems.itemKey)).all()
      return {
        snapshots: picked.map(snapshot => ({ ...snapshot, kind: snapshot.kind as
          'spec' | 'context' | 'policy' | 'environment' })),
        deliveries: manifest,
      }
    },
    diagnosticEvidence(executionId) {
      const db = database()
      const command = db.select({
        phase: commands.phase, createdAt: commands.createdAt, sentAt: commands.sentAt, acceptedAt: commands.acceptedAt,
      }).from(commands).where(and(eq(commands.executionId, executionId), eq(commands.kind, 'start'))).get()
      const receiptsRows = db.select({ receivedAt: receipts.receivedAt, accepted: receipts.accepted })
        .from(receipts).where(eq(receipts.executionId, executionId))
        .orderBy(desc(receipts.receivedAt)).limit(20).all()
      return {
        ...(command ? { command } : {}),
        receipts: receiptsRows.map(row => ({ receivedAt: row.receivedAt, accepted: row.accepted })),
      }
    },
  }
}
