// SQLite context repository: fixed snapshots, runtime session bindings and context lookups.
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { artifacts, deliveryAttempts } from './schema/delivery.js'
import { executions, messages, runtimeSessionBindings, snapshots, turns } from './schema/execution.js'
import { tasks } from './schema/tasks.js'
import { inputRefs } from './schema/workspaces.js'

export function createContextRepo(database: () => BetterSQLite3Database): LocalTransaction['context'] {
  return {
    snapshot(executionId) {
      return database().select({
        id: snapshots.id, executionId: snapshots.executionId, kind: snapshots.kind, sequence: snapshots.sequence,
        schemaVersion: snapshots.schemaVersion, contentJson: snapshots.contentJson, digest: snapshots.digest,
        capturedAt: snapshots.capturedAt,
      }).from(snapshots).where(and(
        eq(snapshots.executionId, executionId), eq(snapshots.kind, 'context'), eq(snapshots.sequence, 1),
      )).get()
    },
    policyContent(executionId) {
      return database().select({ contentJson: snapshots.contentJson }).from(snapshots).where(and(
        eq(snapshots.executionId, executionId), eq(snapshots.kind, 'policy'), eq(snapshots.sequence, 1),
      )).get()?.contentJson
    },
    execution(executionId) {
      return database().select({
        executionId: executions.id, taskId: tasks.id, sessionId: executions.sessionId,
        turnId: turns.id, turnNo: turns.turnNo, ownerId: tasks.ownerId, workspaceId: tasks.workspaceId,
      }).from(executions)
        .innerJoin(turns, eq(turns.id, executions.turnId))
        .innerJoin(tasks, eq(tasks.id, executions.taskId))
        .where(eq(executions.id, executionId)).get()
    },
    messages(sessionId, ids) {
      if (!ids.length) return []
      return database().select({
        id: messages.id, sessionId: messages.sessionId, turnId: messages.turnId, role: messages.role,
        kind: messages.kind, content: messages.content, sequence: messages.sequence, createdAt: messages.createdAt,
      }).from(messages)
        .where(and(eq(messages.sessionId, sessionId), inArray(messages.id, ids))).all()
        .map(message => ({ ...message, role: message.role as 'user' | 'assistant', kind: message.kind as 'answer' | 'outcome_notice' }))
    },
    turnMessages(turnId) {
      return database().select({
        id: messages.id, sessionId: messages.sessionId, turnId: messages.turnId, role: messages.role,
        kind: messages.kind, content: messages.content, sequence: messages.sequence, createdAt: messages.createdAt,
      }).from(messages).where(eq(messages.turnId, turnId)).orderBy(asc(messages.sequence)).all()
        .map(message => ({ ...message, role: message.role as 'user' | 'assistant', kind: message.kind as 'answer' | 'outcome_notice' }))
    },
    inputRefs(ids) {
      if (!ids.length) return []
      return database().select({
        id: inputRefs.id, workspaceId: inputRefs.workspaceId, ownerId: inputRefs.ownerId, version: inputRefs.version,
        name: inputRefs.name, mediaType: inputRefs.mediaType, sizeBytes: inputRefs.sizeBytes, sha256: inputRefs.sha256,
        createdAt: inputRefs.createdAt, expiresAt: inputRefs.expiresAt, purgedAt: inputRefs.purgedAt,
      }).from(inputRefs).where(inArray(inputRefs.id, ids)).all()
    },
    inputObjects(ids) {
      if (!ids.length) return []
      return database().select({
        id: inputRefs.id, objectRef: inputRefs.objectRef, sha256: inputRefs.sha256, sizeBytes: inputRefs.sizeBytes,
      }).from(inputRefs).where(inArray(inputRefs.id, ids)).all()
    },
    artifacts(taskId, ids) {
      if (!ids.length) return []
      return database().select({
        id: artifacts.id, taskId: tasks.id, turnId: executions.turnId, executionId: artifacts.executionId,
        workspaceId: tasks.workspaceId, ownerId: tasks.ownerId, name: artifacts.name, sha256: artifacts.sha256,
        availability: artifacts.availability, expiresAt: artifacts.expiresAt, purgedAt: artifacts.purgedAt,
      }).from(artifacts)
        .innerJoin(deliveryAttempts, eq(deliveryAttempts.id, artifacts.attemptId))
        .innerJoin(executions, eq(executions.id, artifacts.executionId))
        .innerJoin(tasks, eq(tasks.id, deliveryAttempts.taskId))
        .where(and(eq(tasks.id, taskId), inArray(artifacts.id, ids))).all()
    },
    bindNativeSession(binding) {
      const db = database()
      const current = db.select().from(runtimeSessionBindings)
        .where(and(eq(runtimeSessionBindings.executionId, binding.executionId), isNull(runtimeSessionBindings.endedAt))).get()
      if (current && current.runtime === binding.runtime && current.nativeSessionId === binding.nativeSessionId) {
        return { ...current, runtime: current.runtime as 'pi' | 'codex' }
      }
      if (current && binding.boundAt < current.boundAt) throw new Error('Stale native session binding')
      const conflict = db.select().from(runtimeSessionBindings)
        .where(and(eq(runtimeSessionBindings.runtime, binding.runtime),
          eq(runtimeSessionBindings.nativeSessionId, binding.nativeSessionId), isNull(runtimeSessionBindings.endedAt))).get()
      if (conflict && conflict.executionId !== binding.executionId) throw new Error('Native session already bound')
      if (current) {
        db.update(runtimeSessionBindings).set({ endedAt: binding.boundAt })
          .where(eq(runtimeSessionBindings.id, current.id)).run()
      }
      db.insert(runtimeSessionBindings).values({
        id: binding.id, executionId: binding.executionId, runtime: binding.runtime,
        nativeSessionId: binding.nativeSessionId, boundAt: binding.boundAt,
      }).run()
      return {
        id: binding.id, executionId: binding.executionId, runtime: binding.runtime,
        nativeSessionId: binding.nativeSessionId, boundAt: binding.boundAt, endedAt: null,
      }
    },
    currentBinding(executionId) {
      const row = database().select().from(runtimeSessionBindings)
        .where(and(eq(runtimeSessionBindings.executionId, executionId), isNull(runtimeSessionBindings.endedAt))).get()
      return row ? { ...row, runtime: row.runtime as 'pi' | 'codex' } : undefined
    },
    bindings(executionId) {
      return database().select().from(runtimeSessionBindings)
        .where(eq(runtimeSessionBindings.executionId, executionId))
        .orderBy(asc(runtimeSessionBindings.boundAt), asc(runtimeSessionBindings.id)).all()
        .map(row => ({ ...row, runtime: row.runtime as 'pi' | 'codex' }))
    },
    bindingByNative(runtime, nativeSessionId) {
      const row = database().select().from(runtimeSessionBindings)
        .where(and(eq(runtimeSessionBindings.runtime, runtime),
          eq(runtimeSessionBindings.nativeSessionId, nativeSessionId), isNull(runtimeSessionBindings.endedAt))).get()
      return row ? { ...row, runtime: row.runtime as 'pi' | 'codex' } : undefined
    },
  }
}
