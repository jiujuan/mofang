// SQLite task repository: queries and transactional writes for tasks, turns, execution evidence and reviews.
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { alias } from 'drizzle-orm/sqlite-core'
import { deliverySummarySchema, sessionEventSchema } from '@mofang/contracts/public'
import {
  canTransitionExecution, executionTransitionEvent, holdsSlots, runtimeOutcomeForExecution,
  taskResultForExecution, unsettledExecutionStates, type LocalTransaction,
} from '@mofang/platform-core/dependencies'
import { agentVersions } from './schema/catalog.js'
import { artifacts, deliveryAttempts, deliveryItems } from './schema/delivery.js'
import { events } from './schema/events.js'
import {
  commands, executions, leases, messages, receipts, reviews, runtimeSessionBindings, sessions, slotHolds, snapshots,
  turnInputs, turns,
} from './schema/execution.js'
import { tasks } from './schema/tasks.js'
import { inputRefs } from './schema/workspaces.js'

const spec = alias(snapshots, 'fixed_spec')
const context = alias(snapshots, 'fixed_context')
const environment = alias(snapshots, 'last_environment')
const history = alias(snapshots, 'environment_history')
const latestTurn = alias(turns, 'latest_turn')

const occupiedStates = sql.raw(`(${unsettledExecutionStates.filter(state => state !== 'Queued')
  .map(state => `'${state}'`).join(',')})`)
function releaseLease(db: BetterSQLite3Database, executionId: string, now: number) {
  const live = db.select({ id: leases.id }).from(leases)
    .where(and(eq(leases.executionId, executionId), isNull(leases.releasedAt))).get()
  if (!live) return
  db.update(leases).set({ releasedAt: now }).where(eq(leases.id, live.id)).run()
  db.update(slotHolds).set({ releasedAt: now })
    .where(and(eq(slotHolds.leaseId, live.id), isNull(slotHolds.releasedAt))).run()
}
const commandPhase = { Queued: 'pending', Preparing: 'claimed', Starting: 'sending', Cancelled: 'voided' } as const
const currentTurnNo = sql<number>`(select max(${latestTurn.turnNo}) from ${turns} as ${sql.identifier('latest_turn')}
  where ${latestTurn.taskId} = ${tasks.id})`

// A turn may own several attempts; projections read the latest attempt unless an execution id is named.
const latestAttemptOfTurn = sql`(select max(attempt_history.attempt_no) from executions attempt_history
  where attempt_history.turn_id = ${turns.id})`

// LIKE wildcards in user input are literal text: escape them before building a prefix pattern.
// The caller has already bounded the query through the public contract.
function searchPattern(query: string) {
  const escaped = query.replace(/[\\%_]/g, char => `\\${char}`)
  return `${escaped}%`
}

// Only tasks already scoped to the caller reach this predicate. Matching covers the published
// version label as well, so the name a user sees in the agent picker is searchable.
function matchesQuery(query: string | undefined) {
  if (!query) return undefined
  const pattern = searchPattern(query)
  return or(
    sql`${tasks.id} like ${pattern} escape '\\'`,
    sql`${tasks.goal} like ${pattern} escape '\\'`,
    sql`${agentVersions.name} like ${pattern} escape '\\'`,
  )
}

export function createTasksRepo(database: () => BetterSQLite3Database, markSessionEvent?: (sessionId: string) => void): LocalTransaction['tasks'] {
  function query(anyAttempt = false) {
    return database().select({
      task: tasks, session: sessions, turn: turns, execution: executions, start: commands, eventId: events.id,
      specJson: spec.contentJson, contextJson: context.contentJson, environmentJson: environment.contentJson,
    }).from(tasks)
      .innerJoin(sessions, eq(sessions.taskId, tasks.id))
      .innerJoin(turns, eq(turns.sessionId, sessions.id))
      .innerJoin(executions, anyAttempt
        ? eq(executions.turnId, turns.id)
        : and(eq(executions.turnId, turns.id), sql`${executions.attemptNo} = ${latestAttemptOfTurn}`))
      .innerJoin(commands, and(eq(commands.executionId, executions.id), eq(commands.kind, 'start')))
      .innerJoin(events, and(eq(events.sessionId, sessions.id), eq(events.sequence, sessions.lastSequence)))
      .innerJoin(spec, and(eq(spec.executionId, executions.id), eq(spec.kind, 'spec'), eq(spec.sequence, 1)))
      .innerJoin(context, and(eq(context.executionId, executions.id), eq(context.kind, 'context'), eq(context.sequence, 1)))
      .innerJoin(environment, and(eq(environment.executionId, executions.id), eq(environment.kind, 'environment'),
        eq(environment.sequence, sql<number>`(select max(${history.sequence}) from ${snapshots} as ${sql.identifier('environment_history')}
          where ${history.executionId} = ${executions.id} and ${history.kind} = 'environment')`)))
  }

  // Agent-name matching needs the published version label. Join only for searched lists so the
  // common path keeps its existing plan; every task references a version by a non-null FK.
  function searchQuery(text: string | undefined) {
    return text ? query().innerJoin(agentVersions, eq(agentVersions.id, tasks.agentVersionId)) : query()
  }

  // Count with the exact same authorization and search predicates as the list, without a page
  // boundary. Each task yields one joined row, so counting the subquery matches visible rows.
  function countScoped(text: string | undefined, scope: SQL[]) {
    const rows = searchQuery(text).where(and(...scope, matchesQuery(text))).as('matched')
    return database().select({ value: sql<number>`count(*)` }).from(rows).get()
  }

  return {
    add({ inputs, sessionId, turnId, messageId, executionId, commandId, eventId, snapshots: fixedSnapshots, deliveries, ...task }) {
      const db = database()
      const now = task.acceptedAt
      db.insert(tasks).values({ ...task, updatedAt: now }).run()
      db.insert(sessions).values({ id: sessionId, taskId: task.id, lastSequence: 1, createdAt: now }).run()
      db.insert(turns).values({
        id: turnId, taskId: task.id, sessionId, turnNo: 1, requestId: task.requestId, status: 'pending', createdAt: now,
      }).run()
      db.insert(messages).values({
        id: messageId, sessionId, turnId, role: 'user', sequence: 1, createdAt: now,
        content: task.instructions ? `${task.goal}\n${task.instructions}` : task.goal,
      }).run()
      if (inputs?.length) {
        db.insert(turnInputs).values(inputs.map(input => ({ ...input, turnId }))).run()
      }
      db.insert(executions).values({ id: executionId, taskId: task.id, sessionId, turnId, createdAt: now }).run()
      db.insert(snapshots).values(fixedSnapshots.map(snapshot => ({
        ...snapshot, schemaVersion: snapshot.schemaVersion ?? 1, executionId, sequence: 1, capturedAt: now,
      }))).run()
      db.insert(deliveryItems).values(deliveries.map(item => ({
        ...item, taskId: task.id, executionId, minCount: 1, maxCount: 1,
      }))).run()
      db.insert(events).values({
        id: eventId, sessionId, executionId, turnId, attemptNo: 1, sequence: 1, taskRevision: 1,
        eventType: 'task.accepted', source: 'platform',
        sourceKey: eventId, payloadJson: JSON.stringify({ execution_state: 'Queued' }), occurredAt: now, receivedAt: now,
      }).run()
      db.insert(commands).values({
        id: commandId, executionId, kind: 'start', dedupeKey: 'initial', payloadJson: '{}', createdAt: now,
      }).run()
      markSessionEvent?.(sessionId)
    },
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
    acceptTurn(turn) {
      const db = database()
      const now = turn.turn.createdAt
      const projection = db.update(tasks).set({ revision: turn.revision, result: 'pending', updatedAt: now })
        .where(and(eq(tasks.id, turn.taskId), eq(tasks.ownerId, turn.ownerId), eq(tasks.revision, turn.expected.revision))).run()
      const cursor = db.update(sessions).set({ lastSequence: turn.sequence })
        .where(and(eq(sessions.id, turn.sessionId), eq(sessions.lastSequence, turn.expected.lastSequence))).run()
      if (projection.changes !== 1 || cursor.changes !== 1) throw new Error('Stale task continuation')
      db.insert(turns).values({
        id: turn.turn.id, taskId: turn.taskId, sessionId: turn.sessionId, turnNo: turn.turn.turnNo,
        requestId: turn.requestId, status: 'pending', createdAt: now,
      }).run()
      db.insert(messages).values({
        id: turn.message.id, sessionId: turn.sessionId, turnId: turn.turn.id, role: turn.message.role,
        content: turn.message.content, sequence: turn.message.sequence, createdAt: turn.message.createdAt,
      }).run()
      db.insert(executions).values({
        id: turn.execution.id, taskId: turn.taskId, sessionId: turn.sessionId, turnId: turn.turn.id,
        createdAt: turn.execution.createdAt,
      }).run()
      db.insert(snapshots).values(turn.snapshots.map(snapshot => ({
        ...snapshot, schemaVersion: snapshot.schemaVersion ?? 1, executionId: turn.execution.id,
        sequence: 1, capturedAt: now,
      }))).run()
      db.insert(events).values({
        id: turn.eventId, sessionId: turn.sessionId, executionId: turn.execution.id, turnId: turn.turn.id,
        attemptNo: 1, sequence: turn.sequence, taskRevision: turn.revision, eventType: 'task.accepted', source: 'platform',
        sourceKey: turn.eventId, payloadJson: JSON.stringify({ execution_state: 'Queued' }), occurredAt: now, receivedAt: now,
      }).run()
      db.insert(commands).values({
        id: turn.commandId, executionId: turn.execution.id, kind: 'start', dedupeKey: 'initial', payloadJson: '{}',
        createdAt: now,
      }).run()
      if (turn.inputs?.length) {
        db.insert(turnInputs).values(turn.inputs.map(input => ({ ...input, turnId: turn.turn.id }))).run()
      }
      if (turn.deliveries?.length) {
        db.insert(deliveryItems).values(turn.deliveries.map(item => ({
          ...item, taskId: turn.taskId, executionId: turn.execution.id, minCount: 1, maxCount: 1,
        }))).run()
      }
      markSessionEvent?.(turn.sessionId)
    },
    acceptRetry(retry) {
      const db = database()
      const now = retry.execution.createdAt
      // Compare-and-set on the task revision and session cursor keeps concurrent retries single-winner.
      const projection = db.update(tasks).set({ revision: retry.revision, result: 'pending', updatedAt: now })
        .where(and(eq(tasks.id, retry.taskId), eq(tasks.ownerId, retry.ownerId),
          eq(tasks.revision, retry.expected.revision))).run()
      const cursor = db.update(sessions).set({ lastSequence: retry.sequence })
        .where(and(eq(sessions.id, retry.sessionId), eq(sessions.lastSequence, retry.expected.lastSequence))).run()
      const turnProjection = db.update(turns).set({ status: 'pending' })
        .where(and(eq(turns.id, retry.turnId), eq(turns.taskId, retry.taskId))).run()
      if (projection.changes !== 1 || cursor.changes !== 1 || turnProjection.changes !== 1) {
        throw new Error('Stale task retry')
      }
      db.insert(executions).values({
        id: retry.execution.id, taskId: retry.taskId, sessionId: retry.sessionId, turnId: retry.turnId,
        attemptNo: retry.execution.attemptNo, createdAt: now,
      }).run()
      // Snapshots and the delivery manifest belong to the attempt, so a retry copies them onto the
      // new execution instead of rewriting the failed attempt's fixed records.
      db.insert(snapshots).values(retry.snapshots.map(snapshot => ({
        ...snapshot, executionId: retry.execution.id, capturedAt: now,
      }))).run()
      if (retry.deliveries.length) {
        db.insert(deliveryItems).values(retry.deliveries.map(item => ({
          ...item, taskId: retry.taskId, executionId: retry.execution.id, minCount: 1, maxCount: 1,
        }))).run()
      }
      db.insert(events).values({
        id: retry.eventId, sessionId: retry.sessionId, executionId: retry.execution.id, turnId: retry.turnId,
        attemptNo: retry.execution.attemptNo, sequence: retry.sequence, taskRevision: retry.revision,
        eventType: 'task.retried', source: 'platform', sourceKey: retry.eventId,
        payloadJson: JSON.stringify({
          attempt_no: retry.execution.attemptNo, previous_execution_id: retry.previousExecutionId,
          execution_state: 'Queued',
        }),
        occurredAt: now, receivedAt: now,
      }).run()
      db.insert(commands).values({
        id: retry.commandId, executionId: retry.execution.id, kind: 'start', dedupeKey: 'initial',
        payloadJson: '{}', createdAt: now,
      }).run()
      markSessionEvent?.(retry.sessionId)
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
    turns(taskId) {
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
    findOwned(ownerId, taskId, turnId) {
      return query().where(and(
        eq(tasks.ownerId, ownerId), eq(tasks.id, taskId),
        turnId ? eq(turns.id, turnId) : eq(turns.turnNo, currentTurnNo),
      )).get()
    },
    findOwnedByDiagnostic(ownerId, diagnosticId) {
      return query().where(and(eq(tasks.ownerId, ownerId), eq(tasks.diagnosticId, diagnosticId)))
        .orderBy(desc(tasks.updatedAt), desc(tasks.id)).limit(50).all()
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
    findSession(ownerId, sessionId) {
      return query().where(and(
        eq(tasks.ownerId, ownerId), eq(sessions.id, sessionId), eq(turns.turnNo, currentTurnNo),
      )).get()
    },
    occupied() {
      return query().where(sql`${executions.state} in ${occupiedStates}`)
        .orderBy(asc(executions.createdAt), asc(executions.id)).all()
    },
    execution(executionId) {
      return query(true).where(eq(executions.id, executionId)).get()
    },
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
      const rows = query.limit !== undefined ? ordered.limit(query.limit).all() : ordered.all()
      return rows.map(row => ({
        messageId: row.id, sessionId: row.sessionId, taskId: row.taskId, turnId: row.turnId,
        turnNo: row.turnNo, role: row.role as 'user' | 'assistant',
        kind: row.kind as 'answer' | 'outcome_notice', sequence: row.sequence,
        content: row.content, createdAt: row.createdAt,
      }))
    },
    timelineTurns(taskId) {
      return database().select({
        id: turns.id, turnNo: turns.turnNo, status: turns.status, createdAt: turns.createdAt,
        executionId: executions.id, attemptNo: executions.attemptNo, executionState: executions.state,
      }).from(turns)
        .leftJoin(executions, and(eq(executions.turnId, turns.id), sql`${executions.attemptNo} = ${latestAttemptOfTurn}`))
        .where(eq(turns.taskId, taskId)).orderBy(asc(turns.turnNo)).all()
    },
    recordAssistantMessage(message) {
      // One assistant slot per turn: a retry that later succeeds replaces the earlier outcome notice,
      // and a repeated failure refreshes it with the latest attempt's reason and partial content.
      const written = database().insert(messages).values({
        id: message.id, sessionId: message.sessionId, turnId: message.turnId, role: 'assistant',
        kind: message.kind ?? 'answer', content: message.content, sequence: message.turnNo * 2, createdAt: message.createdAt,
      }).onConflictDoUpdate({
        target: [messages.turnId, messages.role],
        set: { kind: message.kind ?? 'answer', content: message.content, createdAt: message.createdAt },
      }).run()
      return written.changes === 1
    },
    executionAnswerContent(executionId) {
      const rows = database().select({ payloadJson: events.payloadJson }).from(events)
        .where(and(eq(events.executionId, executionId), eq(events.eventType, 'assistant.answer')))
        .orderBy(asc(events.sequence)).all()
      let content = ''
      for (const row of rows) {
        try {
          const payload = JSON.parse(row.payloadJson)
          if (typeof payload?.delta === 'string') content += payload.delta
        } catch {
          // Malformed progress payloads never contribute to the resumable summary.
        }
      }
      return content
    },
    addReview(review) {
      database().insert(reviews).values(review).run()
    },
    executionEvidence(executionId, ids) {
      if (!ids.length) return []
      const db = database()
      const unique = [...new Set(ids)]
      const found = new Map<string, 'command' | 'receipt' | 'event' | 'lease' | 'review'>()
      const record = (rows: { id: string }[], kind: 'command' | 'receipt' | 'event' | 'lease' | 'review') => {
        for (const row of rows) if (!found.has(row.id)) found.set(row.id, kind)
      }
      record(db.select({ id: commands.id }).from(commands)
        .where(and(eq(commands.executionId, executionId), inArray(commands.id, unique))).all(), 'command')
      record(db.select({ id: receipts.id }).from(receipts)
        .where(and(eq(receipts.executionId, executionId), inArray(receipts.id, unique))).all(), 'receipt')
      record(db.select({ id: events.id }).from(events)
        .where(and(eq(events.executionId, executionId), inArray(events.id, unique))).all(), 'event')
      record(db.select({ id: leases.id }).from(leases)
        .where(and(eq(leases.executionId, executionId), inArray(leases.id, unique))).all(), 'lease')
      record(db.select({ id: reviews.id }).from(reviews)
        .where(and(eq(reviews.executionId, executionId), inArray(reviews.id, unique))).all(), 'review')
      return unique.filter(id => found.has(id)).map(id => ({ id, kind: found.get(id)! }))
    },
    events(row, after, limit) {
      return database().select().from(events).where(and(eq(events.sessionId, row.session.id), gt(events.sequence, after)))
        .orderBy(asc(events.sequence)).limit(limit).all().map(event => ({
          kind: 'event', task_revision: event.taskRevision,
          event: sessionEventSchema.parse({
            event_id: event.id, session_id: event.sessionId, execution_id: event.executionId, task_id: row.task.id,
            turn_id: event.turnId, attempt_no: event.attemptNo, sequence: event.sequence, event_version: event.eventVersion,
            event_type: event.eventType, source: event.source,
            payload: JSON.parse(event.payloadJson), occurred_at: new Date(event.occurredAt).toISOString(),
            received_at: new Date(event.receivedAt).toISOString(),
          }),
        }))
    },
    appendContent(row, event) {
      const db = database()
      // One transaction may append several events (e.g. tool requested + decided), so read the
      // current session cursor instead of trusting the row snapshot loaded earlier.
      const current = db.select({ lastSequence: sessions.lastSequence }).from(sessions)
        .where(eq(sessions.id, row.session.id)).get()
      if (!current) return false
      const sequence = current.lastSequence + 1
      const inserted = db.insert(events).values({
        id: event.id, sessionId: row.session.id, executionId: row.execution.id, turnId: row.execution.turnId,
        attemptNo: row.execution.attemptNo, sequence, taskRevision: row.task.revision, eventVersion: 1,
        eventType: event.type, source: event.source ?? 'adapter',
        sourceKey: event.sourceKey, payloadJson: event.payloadJson, occurredAt: event.occurredAt, receivedAt: event.now,
      }).onConflictDoNothing({ target: [events.sessionId, events.source, events.sourceKey] }).run()
      if (inserted.changes !== 1) return false
      const cursor = db.update(sessions).set({ lastSequence: sequence })
        .where(and(eq(sessions.id, row.session.id), eq(sessions.lastSequence, current.lastSequence))).run()
      if (cursor.changes !== 1) throw new Error('Stale session sequence')
      markSessionEvent?.(row.session.id)
      return true
    },
    policyContent(executionId) {
      return database().select({ contentJson: snapshots.contentJson }).from(snapshots)
        .where(and(eq(snapshots.executionId, executionId), eq(snapshots.kind, 'policy'), eq(snapshots.sequence, 1)))
        .get()?.contentJson
    },
    interrupt(executionId) {
      return database().select().from(commands).where(and(eq(commands.executionId, executionId), eq(commands.kind, 'interrupt'))).get()
    },
    markCommand(id, phase, previous, sent) {
      database().update(commands).set({
        phase, ...(sent ? { generation: sent.generation, sentAt: sent.now } : {}),
      }).where(and(eq(commands.id, id), eq(commands.phase, previous))).run()
    },
    recordReceipt(receipt) {
      return database().insert(receipts).values(receipt).onConflictDoNothing({
        target: [receipts.generation, receipts.executionId, receipts.sourceKey],
      }).run().changes === 1
    },
    listOwned(ownerId, workspaceId, after, limit, query) {
      const boundary = after && or(lt(tasks.updatedAt, after.task.updatedAt),
        and(eq(tasks.updatedAt, after.task.updatedAt), lt(tasks.id, after.task.id)))
      return searchQuery(query).where(and(
        eq(tasks.ownerId, ownerId), eq(tasks.workspaceId, workspaceId), eq(turns.turnNo, currentTurnNo),
        boundary, matchesQuery(query),
      )).orderBy(desc(tasks.updatedAt), desc(tasks.id)).limit(limit).all()
    },
    listRecentOwned(ownerId, after, limit, query) {
      const boundary = after && or(lt(tasks.updatedAt, after.task.updatedAt),
        and(eq(tasks.updatedAt, after.task.updatedAt), lt(tasks.id, after.task.id)))
      return searchQuery(query).where(and(
        eq(tasks.ownerId, ownerId), eq(turns.turnNo, currentTurnNo), boundary, matchesQuery(query),
      )).orderBy(desc(tasks.updatedAt), desc(tasks.id)).limit(limit).all()
    },
    countOwned(ownerId, workspaceId, query) {
      return countScoped(query, [
        eq(tasks.ownerId, ownerId), eq(tasks.workspaceId, workspaceId), eq(turns.turnNo, currentTurnNo),
      ])?.value ?? 0
    },
    countRecentOwned(ownerId, query) {
      return countScoped(query, [
        eq(tasks.ownerId, ownerId), eq(turns.turnNo, currentTurnNo),
      ])?.value ?? 0
    },
    deliveries(taskId) {
      const db = database()
      const latest = db.select({ executionId: executions.id }).from(executions)
        .innerJoin(turns, eq(turns.id, executions.turnId))
        .where(eq(executions.taskId, taskId))
        .orderBy(desc(turns.turnNo), desc(executions.attemptNo)).limit(1).get()
      if (!latest) return []
      const rows = db.select({ key: deliveryItems.itemKey, required: deliveryItems.required, status: deliveryItems.status })
        .from(deliveryItems).where(and(eq(deliveryItems.taskId, taskId), eq(deliveryItems.executionId, latest.executionId)))
        .orderBy(asc(deliveryItems.itemKey)).all()
      return rows.map(row => deliverySummarySchema.parse(row))
    },
    markDeliveryDelivered({ taskId, executionId, turnId, sessionId, item, artifactId, now, eventId }) {
      const db = database()
      const source = db.select({
        revision: tasks.revision, lastSequence: sessions.lastSequence,
        turnNo: turns.turnNo, attemptNo: executions.attemptNo,
        latestTurnNo: currentTurnNo, latestAttemptNo: latestAttemptOfTurn,
      }).from(executions)
        .innerJoin(turns, eq(turns.id, executions.turnId))
        .innerJoin(sessions, eq(sessions.id, executions.sessionId))
        .innerJoin(tasks, eq(tasks.id, executions.taskId))
        .where(and(eq(executions.id, executionId), eq(turns.id, turnId), eq(sessions.id, sessionId), eq(tasks.id, taskId)))
        .get()
      if (!source) throw new Error('Missing delivery execution')

      // Historical deliveries advance the event stream and revision so clients refresh their artifacts.
      const revision = source.revision + 1
      const sequence = source.lastSequence + 1
      const isLatestAttempt = source.attemptNo === source.latestAttemptNo
      const taskWrite = db.update(tasks).set({
        revision, updatedAt: now,
        ...(isLatestAttempt && source.turnNo === source.latestTurnNo ? { result: 'delivered' } : {}),
      }).where(and(eq(tasks.id, taskId), eq(tasks.revision, source.revision))).run()
      if (isLatestAttempt) {
        const turnWrite = db.update(turns).set({ status: 'delivered' }).where(eq(turns.id, turnId)).run()
        if (turnWrite.changes !== 1) throw new Error('Stale delivery turn')
      }
      const sessionWrite = db.update(sessions).set({ lastSequence: sequence })
        .where(and(eq(sessions.id, sessionId), eq(sessions.lastSequence, source.lastSequence))).run()
      if (taskWrite.changes !== 1 || sessionWrite.changes !== 1) {
        throw new Error('Stale delivery completion')
      }
      db.insert(events).values({
        id: eventId, sessionId, executionId, turnId, attemptNo: source.attemptNo, sequence, taskRevision: revision,
        eventVersion: 1, eventType: 'delivery.updated', source: 'collector', sourceKey: eventId,
        payloadJson: JSON.stringify({ item, artifact_ids: [artifactId] }), occurredAt: now, receivedAt: now,
      }).run()
      markSessionEvent?.(sessionId)
    },
    nextQueued(after, now) {
      const boundary = after && or(gt(executions.createdAt, after.execution.createdAt),
        and(eq(executions.createdAt, after.execution.createdAt), gt(executions.id, after.execution.id)))
      const notCooling = sql`coalesce(julianday(json_extract(${environment.contentJson}, '$.queue_wait.cooldown_until'))
        <= julianday(${new Date(now).toISOString()}), 1)`
      // FIFO order: created_at, id. Dynamic priority is reserved to be prepended to this ordering key.
      return query().where(and(eq(executions.state, 'Queued'), eq(commands.phase, 'pending'), boundary, notCooling))
        .orderBy(asc(executions.createdAt), asc(executions.id)).get()
    },
    change(current, change) {
      const { task, execution, session, start } = current
      const { state, now, eventId } = change
      if (!canTransitionExecution(execution.state, state)) throw new Error('Invalid execution transition')
      const db = database()
      const revision = task.revision + 1
      const executionRevision = execution.revision + 1
      const sequence = session.lastSequence + 1
      const failurePhase = state === 'Failed' ? change.phase ?? 'preparation' : null
      const result = taskResultForExecution(state, failurePhase)
      const outcome = runtimeOutcomeForExecution(state, failurePhase)
      const changed = db.update(executions).set({
        state, revision: executionRevision, finishedAt: result !== 'pending' ? now : null, runtimeOutcome: outcome,
        failurePhase, errorCode: state === 'Failed' || state === 'Unknown' ? change.errorCode : null,
        ...(state === 'Starting' ? { deadlineAt: now + change.timeoutMs } : {}),
        ...(state === 'Running' ? { startedAt: execution.startedAt ?? now } : {}),
        ...(state === 'Interrupting' ? { stopRequestedAt: now, stopReason: change.reason } : {}),
        ...(state === 'Finalizing' || (outcome && result !== 'pending')
          ? { runtimeEndedAt: execution.runtimeEndedAt ?? now } : {}),
      }).where(and(eq(executions.id, execution.id), eq(executions.revision, execution.revision),
        eq(executions.state, execution.state))).run()
      if (state in commandPhase || failurePhase === 'preparation' && start.generation === null) {
        const command = db.update(commands).set({
          phase: state === 'Failed' ? 'voided' : commandPhase[state as keyof typeof commandPhase], revision: executionRevision,
          generation: state === 'Starting' ? change.generation : null, sentAt: state === 'Starting' ? now : null,
        }).where(and(eq(commands.id, start.id), eq(commands.phase, start.phase))).run()
        if (command.changes !== 1) throw new Error('Stale dispatch command')
      }
      if (state === 'Interrupting') {
        db.insert(commands).values({ id: change.commandId, executionId: execution.id, kind: 'interrupt',
          dedupeKey: 'stop', revision: executionRevision, payloadJson: JSON.stringify({ reason: change.reason }), createdAt: now }).run()
      }
      const projection = db.update(tasks).set({ revision, result, updatedAt: now })
        .where(and(eq(tasks.id, task.id), eq(tasks.revision, task.revision))).run()
      const turnProjection = db.update(turns).set({ status: result })
        .where(and(eq(turns.id, execution.turnId),
          sql`${execution.attemptNo} = (select max(attempt_history.attempt_no) from executions attempt_history
            where attempt_history.turn_id = ${execution.turnId})`)).run()
      const cursor = db.update(sessions).set({ lastSequence: sequence })
        .where(and(eq(sessions.id, session.id), eq(sessions.lastSequence, session.lastSequence))).run()
      if ([changed, projection, turnProjection, cursor].some(write => write.changes !== 1)) {
        throw new Error('Stale task transition')
      }
      if (!holdsSlots(state)) releaseLease(db, execution.id, now)
      if (state === 'Queued' && change.snapshot) {
        db.insert(snapshots).values({ ...change.snapshot, executionId: execution.id, kind: 'environment',
          sequence, capturedAt: now }).run()
      }
      const transitionEvent = executionTransitionEvent(state)
      db.insert(events).values({
        id: eventId, sessionId: session.id, executionId: execution.id, turnId: execution.turnId,
        attemptNo: execution.attemptNo, sequence, taskRevision: revision,
        eventType: transitionEvent.eventType, source: transitionEvent.source, sourceKey: eventId,
        payloadJson: JSON.stringify(state === 'Finalizing' ? { outcome: change.evidence.outcome }
          : state === 'Succeeded' ? { item: change.item, artifact_ids: [change.artifactId] }
            : { execution_state: state, task_result: result }), occurredAt: now, receivedAt: now,
      }).run()
      markSessionEvent?.(session.id)
    },
  }
}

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
