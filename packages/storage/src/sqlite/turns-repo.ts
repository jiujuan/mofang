// SQLite turn repository: turns, messages and session cursors, including acceptance and retry writes.
import { and, asc, eq, gt, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { deliveryItems } from './schema/delivery.js'
import { events } from './schema/events.js'
import { commands, executions, messages, sessions, snapshots, turnInputs, turns } from './schema/execution.js'
import { tasks } from './schema/tasks.js'
import { latestAttemptOfTurn } from './task-sql.js'

export function createTurnsRepo(database: () => BetterSQLite3Database, markSessionEvent?: (sessionId: string) => void): LocalTransaction['turns'] {
  return {
    addTurn(accepted) {
      const db = database()
      db.insert(turns).values({
        id: accepted.id, taskId: accepted.taskId, sessionId: accepted.sessionId, turnNo: accepted.turnNo,
        requestId: accepted.requestId, status: accepted.status ?? 'pending', createdAt: accepted.createdAt,
      }).run()
      if (accepted.messages.length) {
        db.insert(messages).values(accepted.messages.map(message => ({
          ...message, sessionId: accepted.sessionId, turnId: accepted.id,
        }))).run()
      }
      if (accepted.inputs?.length) {
        db.insert(turnInputs).values(accepted.inputs.map(input => ({
          turnId: accepted.id, taskId: input.taskId, workspaceId: input.workspaceId, inputId: input.inputId,
          position: input.position, nameKey: input.nameKey, sha256: input.sha256,
        }))).run()
      }
    },
    acceptTurn(plan) {
      const db = database()
      const projection = db.update(tasks).set(plan.task)
        .where(and(
          eq(tasks.id, plan.expected.taskId), eq(tasks.ownerId, plan.expected.ownerId),
          eq(tasks.revision, plan.expected.revision),
        )).run()
      const cursor = db.update(sessions).set({ lastSequence: plan.session.lastSequence })
        .where(and(eq(sessions.id, plan.session.id), eq(sessions.lastSequence, plan.expected.lastSequence))).run()
      if (projection.changes !== 1 || cursor.changes !== 1) throw new Error('Stale task continuation')
      db.insert(turns).values(plan.turn).run()
      db.insert(messages).values(plan.message).run()
      db.insert(executions).values(plan.execution).run()
      db.insert(snapshots).values(plan.snapshots).run()
      db.insert(events).values(plan.event).run()
      db.insert(commands).values(plan.command).run()
      if (plan.inputs.length) {
        db.insert(turnInputs).values(plan.inputs).run()
      }
      if (plan.deliveries.length) {
        db.insert(deliveryItems).values(plan.deliveries).run()
      }
      markSessionEvent?.(plan.session.id)
    },
    acceptRetry(plan) {
      const db = database()
      // Compare-and-set on the task revision and session cursor keeps concurrent retries single-winner.
      const projection = db.update(tasks).set(plan.task)
        .where(and(
          eq(tasks.id, plan.expected.taskId), eq(tasks.ownerId, plan.expected.ownerId),
          eq(tasks.revision, plan.expected.revision),
        )).run()
      const cursor = db.update(sessions).set({ lastSequence: plan.session.lastSequence })
        .where(and(eq(sessions.id, plan.session.id), eq(sessions.lastSequence, plan.expected.lastSequence))).run()
      const turnProjection = db.update(turns).set({ status: plan.turn.status })
        .where(and(eq(turns.id, plan.turn.id), eq(turns.taskId, plan.turn.taskId))).run()
      if (projection.changes !== 1 || cursor.changes !== 1 || turnProjection.changes !== 1) {
        throw new Error('Stale task retry')
      }
      db.insert(executions).values(plan.execution).run()
      // Snapshots and the delivery manifest belong to the attempt, so a retry copies them onto the
      // new execution instead of rewriting the failed attempt's fixed records.
      db.insert(snapshots).values(plan.snapshots).run()
      if (plan.deliveries.length) {
        db.insert(deliveryItems).values(plan.deliveries).run()
      }
      db.insert(events).values(plan.event).run()
      db.insert(commands).values(plan.command).run()
      markSessionEvent?.(plan.session.id)
    },
    list(taskId) {
      return database().select({
        id: turns.id, taskId: turns.taskId, sessionId: turns.sessionId, turnNo: turns.turnNo,
        requestId: turns.requestId, status: turns.status, createdAt: turns.createdAt,
        executionId: executions.id, attemptNo: executions.attemptNo,
      }).from(turns)
        .leftJoin(executions, and(eq(executions.turnId, turns.id), sql`${executions.attemptNo} = ${latestAttemptOfTurn}`))
        .where(eq(turns.taskId, taskId)).orderBy(asc(turns.turnNo)).all()
    },
    messages(sessionId, after = 0, limit = 100) {
      return database().select({
        id: messages.id, sessionId: messages.sessionId, turnId: messages.turnId, role: messages.role,
        kind: messages.kind, content: messages.content, sequence: messages.sequence, createdAt: messages.createdAt,
      }).from(messages)
        .where(and(eq(messages.sessionId, sessionId), gt(messages.sequence, after)))
        .orderBy(asc(messages.sequence)).limit(limit).all()
        .map(message => ({ ...message, role: message.role as 'user' | 'assistant', kind: message.kind as 'answer' | 'outcome_notice' }))
    },
    recordAssistantMessage(message) {
      // One assistant slot per turn: a retry that later succeeds replaces the earlier outcome notice,
      // and a repeated failure refreshes it with the latest attempt's reason and partial content.
      const written = database().insert(messages).values({
        id: message.id, sessionId: message.sessionId, turnId: message.turnId, role: 'assistant',
        kind: message.kind, content: message.content, sequence: message.sequence, createdAt: message.createdAt,
      }).onConflictDoUpdate({
        target: [messages.turnId, messages.role],
        set: { kind: message.kind, content: message.content, createdAt: message.createdAt },
      }).run()
      return written.changes === 1
    },
    messageSequence(sessionId, messageId) {
      return database().select({ sequence: messages.sequence }).from(messages)
        .where(and(eq(messages.sessionId, sessionId), eq(messages.id, messageId))).get()?.sequence
    },
    sessionMessages(sessionId, query) {
      const conditions = [eq(messages.sessionId, sessionId)]
      if (query.afterSequence !== undefined) conditions.push(gt(messages.sequence, query.afterSequence))
      if (query.turnId !== undefined) conditions.push(eq(messages.turnId, query.turnId))
      const ordered = database().select({
        id: messages.id, sessionId: messages.sessionId, taskId: turns.taskId, turnId: messages.turnId,
        turnNo: turns.turnNo, role: messages.role, kind: messages.kind, content: messages.content,
        sequence: messages.sequence, createdAt: messages.createdAt,
      }).from(messages)
        .innerJoin(turns, eq(turns.id, messages.turnId))
        .where(and(...conditions)).orderBy(asc(messages.sequence))
      return query.limit !== undefined ? ordered.limit(query.limit).all() : ordered.all()
    },
    timelineTurns(taskId) {
      return database().select({
        id: turns.id, turnNo: turns.turnNo, status: turns.status, createdAt: turns.createdAt,
        executionId: executions.id, attemptNo: executions.attemptNo, executionState: executions.state,
      }).from(turns)
        .leftJoin(executions, and(eq(executions.turnId, turns.id), sql`${executions.attemptNo} = ${latestAttemptOfTurn}`))
        .where(eq(turns.taskId, taskId)).orderBy(asc(turns.turnNo)).all()
    },
    turnInputs(turnId) {
      return database().select({
        turnId: turnInputs.turnId, taskId: turnInputs.taskId, workspaceId: turnInputs.workspaceId,
        inputId: turnInputs.inputId, position: turnInputs.position, nameKey: turnInputs.nameKey, sha256: turnInputs.sha256,
      }).from(turnInputs).where(eq(turnInputs.turnId, turnId)).orderBy(asc(turnInputs.position)).all()
    },
  }
}
