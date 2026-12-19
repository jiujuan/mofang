// SQLite delivery repository: per-turn manifests, attempts, artifacts, provenance and authorization reads.
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { artifactProvenanceSchema, artifactSchema, deliverySummarySchema, type DeliveryList } from '@mofang/contracts/public'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { artifacts, deliveryAttempts, deliveryItems } from './schema/delivery.js'
import { events } from './schema/events.js'
import { executions, messages, receipts, sessions, snapshots, turnInputs, turns } from './schema/execution.js'
import { tasks } from './schema/tasks.js'
import { currentTurnNo, latestAttemptOfTurn } from './task-sql.js'

type DeliveryStatus = DeliveryList['items'][number]['status']
type AttemptRow = typeof deliveryAttempts.$inferSelect
type ItemRow = typeof deliveryItems.$inferSelect

function parseRuleName(ruleJson: string, fallbackKey: string) {
  try {
    const value = JSON.parse(ruleJson) as { name?: unknown }
    if (typeof value.name === 'string' && value.name.length > 0) return value.name
  } catch {
    // Legacy or fixture rows may store an empty rule object.
  }
  return fallbackKey === 'result' ? 'result.md' : fallbackKey + '.md'
}

function asAttemptRow(row: AttemptRow | undefined) {
  if (!row) return undefined
  return {
    ...row,
    triggerKind: row.triggerKind as 'initial' | 'automatic' | 'manual',
    status: row.status as 'queued' | 'uploading' | 'failed' | 'verified',
  }
}

export function mediaTypeOf(name: string) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.md')) return 'text/markdown'
  if (lower.endsWith('.csv')) return 'text/csv'
  if (lower.endsWith('.tsv')) return 'text/tab-separated-values'
  if (lower.endsWith('.json')) return 'application/json'
  if (lower.endsWith('.pdf')) return 'application/pdf'
  return 'text/plain'
}

export function createDeliveriesRepo(
  database: () => BetterSQLite3Database, markSessionEvent?: (sessionId: string) => void,
): LocalTransaction['deliveries'] {
  function updateItem(id: string, status: string, reasonCode: string | null) {
    database().update(deliveryItems).set({ status, reasonCode, revision: sql`${deliveryItems.revision} + 1` })
      .where(eq(deliveryItems.id, id)).run()
  }

  function itemRecord(row: ItemRow) {
    return {
      id: row.id, taskId: row.taskId, executionId: row.executionId, itemKey: row.itemKey,
      name: parseRuleName(row.ruleJson, row.itemKey), required: row.required,
      status: row.status as DeliveryStatus, reasonCode: row.reasonCode, ruleJson: row.ruleJson,
    }
  }

  function attemptsFor(executionId: string, itemId?: string) {
    const conditions = [eq(deliveryAttempts.executionId, executionId)]
    if (itemId) conditions.push(eq(deliveryAttempts.itemId, itemId))
    return database().select().from(deliveryAttempts).where(and(...conditions))
      .orderBy(desc(deliveryAttempts.attemptNo)).all()
  }

  function summaryRows(executionId: string): DeliveryList['items'] {
    const db = database()
    const execution = db.select({
      id: executions.id, state: executions.state, failurePhase: executions.failurePhase, errorCode: executions.errorCode,
      turnId: turns.id, taskId: tasks.id, agentVersionId: tasks.agentVersionId,
    }).from(executions)
      .innerJoin(turns, eq(turns.id, executions.turnId))
      .innerJoin(tasks, eq(tasks.id, executions.taskId))
      .where(eq(executions.id, executionId)).get()
    if (!execution) return []
    const itemRows = db.select().from(deliveryItems)
      .where(eq(deliveryItems.executionId, executionId)).orderBy(asc(deliveryItems.itemKey)).all()
    const attemptRows = attemptsFor(executionId)
    const objectRows = db.select().from(artifacts).where(eq(artifacts.executionId, executionId)).all()
    const contextSnapshot = db.select({ id: snapshots.id }).from(snapshots)
      .where(and(eq(snapshots.executionId, executionId), eq(snapshots.kind, 'context'), eq(snapshots.sequence, 1))).get()
    const assistant = db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.turnId, execution.turnId), eq(messages.role, 'assistant')))
      .orderBy(desc(messages.sequence)).limit(1).get()
    return itemRows.map(item => {
      const latest = attemptRows.find(attempt => attempt.itemId === item.id)
      const files = objectRows.filter(file => file.itemId === item.id).map(file => artifactSchema.parse({
        artifact_id: file.id, name: file.name, media_type: file.mediaType, size_bytes: file.sizeBytes,
        sha256: file.sha256, availability: file.availability,
        expires_at: file.expiresAt === null ? null : new Date(file.expiresAt).toISOString(),
        turn_id: execution.turnId, execution_id: file.executionId, agent_version_id: execution.agentVersionId,
        context_snapshot_id: contextSnapshot?.id ?? '', source_event_id: file.sourceEventId,
        source_message_id: assistant?.id ?? null,
      }))
      const interrupted = item.status === 'pending' && execution.failurePhase === 'delivery'
      const status = interrupted
        ? (execution.errorCode === 'candidate_persistence_failed' ? 'invalid' : 'transfer_failed')
        : item.status
      const reason = interrupted ? execution.errorCode : item.reasonCode
      const retryable = status === 'transfer_failed' && execution.state === 'Failed' &&
        execution.failurePhase === 'delivery' && execution.errorCode === 'publish_failed'
      return {
        ...deliverySummarySchema.parse({ key: item.itemKey, required: item.required, status }),
        item_id: item.id, last_attempt_id: latest?.id ?? null, reason_code: reason, artifacts: files,
        allowed_actions: files.some(file => file.availability === 'available') ? ['preview', 'save_as']
          : retryable ? ['retry_delivery'] : [],
      }
    })
  }

  return {
    items(row) {
      return summaryRows(row.execution.id)
    },
    itemsForExecution(executionId) {
      return summaryRows(executionId)
    },
    latestItems(taskId) {
      const db = database()
      const latest = db.select({ executionId: executions.id }).from(executions)
        .innerJoin(turns, eq(turns.id, executions.turnId))
        .where(eq(executions.taskId, taskId))
        .orderBy(desc(turns.turnNo), desc(executions.attemptNo)).limit(1).get()
      if (!latest) return []
      return db.select({ itemKey: deliveryItems.itemKey, required: deliveryItems.required, status: deliveryItems.status })
        .from(deliveryItems).where(and(eq(deliveryItems.taskId, taskId), eq(deliveryItems.executionId, latest.executionId)))
        .orderBy(asc(deliveryItems.itemKey)).all()
    },
    completionSource({ taskId, executionId, turnId, sessionId }) {
      return database().select({
        revision: tasks.revision, lastSequence: sessions.lastSequence,
        turnNo: turns.turnNo, attemptNo: executions.attemptNo,
        latestTurnNo: currentTurnNo, latestAttemptNo: latestAttemptOfTurn,
      }).from(executions)
        .innerJoin(turns, eq(turns.id, executions.turnId))
        .innerJoin(sessions, eq(sessions.id, executions.sessionId))
        .innerJoin(tasks, eq(tasks.id, executions.taskId))
        .where(and(eq(executions.id, executionId), eq(turns.id, turnId), eq(sessions.id, sessionId), eq(tasks.id, taskId)))
        .get()
    },
    completeDelivery(plan) {
      const db = database()
      // Historical deliveries advance the event stream and revision so clients refresh their artifacts.
      const taskWrite = db.update(tasks).set(plan.task)
        .where(and(eq(tasks.id, plan.taskId), eq(tasks.revision, plan.expected.taskRevision))).run()
      if (plan.updateTurn) {
        const turnWrite = db.update(turns).set({ status: 'delivered' }).where(eq(turns.id, plan.turnId)).run()
        if (turnWrite.changes !== 1) throw new Error('Stale delivery turn')
      }
      const sessionWrite = db.update(sessions).set(plan.session)
        .where(and(eq(sessions.id, plan.sessionId), eq(sessions.lastSequence, plan.expected.sessionSequence))).run()
      if (taskWrite.changes !== 1 || sessionWrite.changes !== 1) {
        throw new Error('Stale delivery completion')
      }
      db.insert(events).values(plan.event).run()
      markSessionEvent?.(plan.sessionId)
    },
    // Every attempt of every turn is returned; the delivery service groups them per turn for old and new attempts alike.
    deliveryTurns(taskId) {
      return database().select({
        turnId: turns.id, turnNo: turns.turnNo, taskId: tasks.id, taskOwnerId: tasks.ownerId,
        agentVersionId: tasks.agentVersionId, executionId: executions.id, attemptNo: executions.attemptNo,
        taskResult: turns.status, runtimeOutcome: executions.runtimeOutcome, executionState: executions.state,
        failurePhase: executions.failurePhase,
      }).from(turns)
        .innerJoin(tasks, eq(tasks.id, turns.taskId))
        .innerJoin(executions, eq(executions.turnId, turns.id))
        .where(eq(turns.taskId, taskId))
        .orderBy(asc(turns.turnNo), asc(executions.attemptNo)).all()
        .map(row => ({
          ...row,
          taskResult: row.taskResult as DeliveryList['task_result'],
          runtimeOutcome: row.runtimeOutcome as DeliveryList['runtime_outcome'],
          executionState: row.executionState as DeliveryList['execution_state'],
          failurePhase: row.failurePhase as DeliveryList['failure_phase'],
        }))
    },
    manifest(executionId) {
      return database().select().from(deliveryItems)
        .where(eq(deliveryItems.executionId, executionId)).orderBy(asc(deliveryItems.itemKey)).all()
        .map(itemRecord)
    },
    source(row) {
      const digest = sql<string | null>`json_extract(${receipts.evidenceJson}, '$.candidate_sha256')`
      // Other attempts may append delivery events while this execution is finalizing.
      const result = database().select({
        executionId: events.executionId, sourceEventId: events.id, sha256: digest,
      }).from(events)
        .innerJoin(receipts, and(eq(receipts.executionId, events.executionId),
          eq(receipts.commandId, row.start.id), eq(receipts.generation, row.start.generation ?? ''),
          sql`json_extract(${receipts.evidenceJson}, '$.source_event_id') = ${events.id}`,
          sql`json_extract(${receipts.evidenceJson}, '$.evidence') = 'settled_with_final_answer'`,
          sql`json_extract(${receipts.evidenceJson}, '$.outcome') = 'normal'`))
        .where(and(eq(events.sessionId, row.session.id), eq(events.executionId, row.execution.id),
          eq(events.eventType, 'runtime.finished'), sql`json_extract(${events.payloadJson}, '$.outcome') = 'normal'`))
        .orderBy(desc(events.sequence)).limit(1).get()
      return result?.sha256 && /^[a-f0-9]{64}$/.test(result.sha256) ? { ...result, sha256: result.sha256 } : undefined
    },
    item(executionId, itemId) {
      const row = database().select().from(deliveryItems)
        .where(and(eq(deliveryItems.executionId, executionId), eq(deliveryItems.id, itemId))).get()
      return row ? itemRecord(row) : undefined
    },
    attempt(executionId, itemId) {
      return asAttemptRow(attemptsFor(executionId, itemId)[0])
    },
    activeAttempt(executionId, itemId) {
      const row = database().select().from(deliveryAttempts).where(and(
        eq(deliveryAttempts.executionId, executionId), eq(deliveryAttempts.itemId, itemId),
        inArray(deliveryAttempts.status, ['queued', 'uploading']),
      )).orderBy(desc(deliveryAttempts.attemptNo)).get()
      return asAttemptRow(row)
    },
    findAttempt(executionId, attemptId) {
      const row = database().select().from(deliveryAttempts).where(and(
        eq(deliveryAttempts.executionId, executionId), eq(deliveryAttempts.id, attemptId),
      )).get()
      return asAttemptRow(row)
    },
    addAttempt(attempt) {
      database().insert(deliveryAttempts).values({
        id: attempt.id, taskId: attempt.taskId, itemId: attempt.itemId, executionId: attempt.executionId,
        sourceEventId: attempt.sourceEventId, sourceFileId: attempt.sourceFileId, sourceRef: attempt.sourceRef,
        sha256: attempt.sha256, attemptNo: attempt.attemptNo, retryOf: attempt.retryOf,
        triggerKind: attempt.triggerKind, status: attempt.status, createdAt: attempt.createdAt,
      }).run()
    },
    setItem(itemId, status, reasonCode) {
      updateItem(itemId, status, reasonCode)
    },
    verify(attempt, artifact) {
      const db = database()
      const stored = db.select({ sourceRef: deliveryAttempts.sourceRef }).from(deliveryAttempts)
        .where(eq(deliveryAttempts.id, attempt.id)).get()
      db.insert(artifacts).values({
        id: artifact.id, attemptId: attempt.id, executionId: attempt.executionId, itemId: attempt.itemId,
        sourceFileId: attempt.sourceFileId, sourceEventId: attempt.sourceEventId, sha256: attempt.sha256,
        name: artifact.name, mediaType: artifact.mediaType, sizeBytes: artifact.sizeBytes,
        objectRef: stored?.sourceRef ?? attempt.executionId + '/' + artifact.name,
        validationJson: JSON.stringify({ utf8: true, digest_verified: true, size_verified: true }),
        availability: 'available', registeredAt: artifact.now,
      }).run()
      db.update(deliveryAttempts).set({ status: 'verified', finishedAt: artifact.now })
        .where(eq(deliveryAttempts.id, attempt.id)).run()
      updateItem(attempt.itemId, 'verified', null)
    },
    fail(attempt, failure, now) {
      database().update(deliveryAttempts).set({ status: 'failed', errorCode: failure.reason, finishedAt: now })
        .where(eq(deliveryAttempts.id, attempt.id)).run()
      updateItem(attempt.itemId, failure.status, failure.reason)
    },
    failItem(itemId, failure) {
      updateItem(itemId, failure.status, failure.reason)
    },
    findOwned(actorId, artifactId) {
      return database().select({
        id: artifacts.id, executionId: artifacts.executionId, sha256: artifacts.sha256, sourceEventId: artifacts.sourceEventId,
        workspaceId: tasks.workspaceId, sizeBytes: artifacts.sizeBytes, objectRef: artifacts.objectRef, name: artifacts.name,
        mediaType: artifacts.mediaType, availability: artifacts.availability, expiresAt: artifacts.expiresAt,
      }).from(artifacts)
        .innerJoin(deliveryAttempts, and(eq(deliveryAttempts.id, artifacts.attemptId), eq(deliveryAttempts.status, 'verified')))
        .innerJoin(tasks, eq(tasks.id, deliveryAttempts.taskId))
        .where(and(eq(artifacts.id, artifactId), eq(tasks.ownerId, actorId))).get()
    },
    provenance(actorId, artifactId) {
      const db = database()
      const row = db.select({
        artifact: artifacts, taskId: tasks.id, sessionId: sessions.id,
        turnId: turns.id, turnNo: turns.turnNo, agentVersionId: tasks.agentVersionId,
        executionId: artifacts.executionId,
      }).from(artifacts)
        .innerJoin(deliveryAttempts, eq(deliveryAttempts.id, artifacts.attemptId))
        .innerJoin(executions, eq(executions.id, artifacts.executionId))
        .innerJoin(turns, eq(turns.id, executions.turnId))
        .innerJoin(tasks, eq(tasks.id, executions.taskId))
        .innerJoin(sessions, eq(sessions.taskId, tasks.id))
        .where(and(eq(artifacts.id, artifactId), eq(tasks.ownerId, actorId))).get()
      if (!row) return undefined
      const snapshot = db.select({ id: snapshots.id, digest: snapshots.digest }).from(snapshots)
        .where(and(eq(snapshots.executionId, row.executionId), eq(snapshots.kind, 'context'),
          eq(snapshots.sequence, 1))).get()
      const sourceEvent = db.select({ type: events.eventType }).from(events)
        .where(and(eq(events.id, row.artifact.sourceEventId), eq(events.executionId, row.executionId))).get()
      const assistant = db.select({ id: messages.id }).from(messages)
        .where(and(eq(messages.turnId, row.turnId), eq(messages.role, 'assistant')))
        .orderBy(desc(messages.sequence)).limit(1).get()
      const inputIds = db.select({ inputId: turnInputs.inputId }).from(turnInputs)
        .where(eq(turnInputs.turnId, row.turnId)).orderBy(asc(turnInputs.position)).all()
      if (!snapshot || !sourceEvent) return undefined
      return artifactProvenanceSchema.parse({
        artifact_id: row.artifact.id, name: row.artifact.name, media_type: row.artifact.mediaType,
        size_bytes: row.artifact.sizeBytes, sha256: row.artifact.sha256, availability: row.artifact.availability,
        expires_at: row.artifact.expiresAt === null ? null : new Date(row.artifact.expiresAt).toISOString(),
        task_id: row.taskId, session_id: row.sessionId, turn_id: row.turnId, turn_no: row.turnNo,
        execution_id: row.executionId, agent_version_id: row.agentVersionId,
        context_snapshot_id: snapshot.id, context_snapshot_digest: snapshot.digest,
        input_ref_ids: inputIds.map(input => input.inputId), item_id: row.artifact.itemId,
        attempt_id: row.artifact.attemptId, source_event_id: row.artifact.sourceEventId,
        source_event_type: sourceEvent.type, source_message_id: assistant?.id ?? null,
      })
    },
    markUnavailable(artifactId) {
      database().update(artifacts).set({ availability: 'unavailable' })
        .where(and(eq(artifacts.id, artifactId), eq(artifacts.availability, 'available'))).run()
    },
    executionContext(actorId, executionId) {
      const row = database().select({
        taskId: tasks.id, ownerId: tasks.ownerId, workspaceId: tasks.workspaceId, sessionId: executions.sessionId,
        turnId: executions.turnId, turnStatus: turns.status, executionState: executions.state,
        failurePhase: executions.failurePhase,
      }).from(executions)
        .innerJoin(tasks, eq(tasks.id, executions.taskId))
        .innerJoin(turns, eq(turns.id, executions.turnId))
        .where(and(eq(executions.id, executionId), eq(tasks.ownerId, actorId))).get()
      if (!row) return undefined
      return {
        taskId: row.taskId, ownerId: row.ownerId, workspaceId: row.workspaceId, sessionId: row.sessionId,
        turnId: row.turnId, taskResult: row.turnStatus as DeliveryList['task_result'],
        executionId, executionState: row.executionState as DeliveryList['execution_state'],
        failurePhase: row.failurePhase as DeliveryList['failure_phase'],
      }
    },
  }
}
