// SQLite task repository: ownership-scoped task projections and task acceptance writes.
import { and, asc, desc, eq, gt, gte, inArray, lt, lte, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { alias } from 'drizzle-orm/sqlite-core'
import {
  failedTaskResults, inProgressExecutionStates, isExecutionState, pendingConfirmationStates, problemExecutionStates,
} from '@mofang/contracts/public'
import type { LocalTransaction, TaskQueryFilter } from '@mofang/platform-core/dependencies'
import { agentVersions } from './schema/catalog.js'
import { deliveryItems } from './schema/delivery.js'
import { events } from './schema/events.js'
import {
  commands, executions, messages, sessions, snapshots, turnInputs, turns,
} from './schema/execution.js'
import { tasks } from './schema/tasks.js'
import { currentTurnNo, latestAttemptOfTurn } from './task-sql.js'

const spec = alias(snapshots, 'fixed_spec')
const context = alias(snapshots, 'fixed_context')
const environment = alias(snapshots, 'last_environment')
const history = alias(snapshots, 'environment_history')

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

// Overview tab SQL mirrors matchesOverviewTab in platform-core/tasks/task-overview.ts using the same contract sets.
function tabCondition(tab: TaskQueryFilter['tab']): SQL | undefined {
  switch (tab) {
    case undefined:
    case 'all':
      return undefined
    case 'in_progress':
      return and(eq(tasks.result, 'pending'), inArray(executions.state, [...inProgressExecutionStates]))
    case 'pending':
      return or(eq(tasks.result, 'awaiting_input'), inArray(executions.state, [...pendingConfirmationStates]))
    case 'delivered':
      return eq(tasks.result, 'delivered')
    case 'delivery_failed':
      return eq(tasks.result, 'delivery_failed')
    case 'abnormal':
      return or(inArray(tasks.result, [...failedTaskResults]), inArray(executions.state, [...problemExecutionStates]))
    default:
      return sql`0`
  }
}

// Filters only narrow the caller-scoped row set: ownership and workspace predicates live outside this builder.
function matchesFilter(filter: TaskQueryFilter | undefined): SQL | undefined {
  if (!filter) return undefined
  return and(
    filter.status === undefined
      ? undefined
      : isExecutionState(filter.status) ? eq(executions.state, filter.status) : eq(tasks.result, filter.status),
    filter.agent_id === undefined ? undefined : eq(agentVersions.agentId, filter.agent_id),
    filter.updatedAfter === undefined ? undefined : gte(tasks.updatedAt, filter.updatedAfter),
    filter.updatedBefore === undefined ? undefined : lte(tasks.updatedAt, filter.updatedBefore),
    tabCondition(filter.tab),
  )
}

export function createTasksRepo(
  database: () => BetterSQLite3Database,
  markSessionEvent?: (sessionId: string) => void,
  markDispatchWake?: () => void,
): LocalTransaction['tasks'] {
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

  // Agent-name and agent_id matching need the published version row. Join only for filtered lists so the
  // common path keeps its existing plan; every task references a version by a non-null FK.
  function searchQuery(text: string | undefined, filter?: TaskQueryFilter) {
    return text || filter?.agent_id ? query().innerJoin(agentVersions, eq(agentVersions.id, tasks.agentVersionId)) : query()
  }

  // Count with the exact same authorization, search and filter predicates as the list, without a page
  // boundary. Each task yields one joined row, so counting the subquery matches visible rows.
  function countScoped(text: string | undefined, scope: SQL[], filter?: TaskQueryFilter) {
    const rows = searchQuery(text, filter).where(and(...scope, matchesQuery(text), matchesFilter(filter))).as('matched')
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
      // A newly accepted execution starts Queued and needs immediate scheduler attention.
      markDispatchWake?.()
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
    findSession(ownerId, sessionId) {
      return query().where(and(
        eq(tasks.ownerId, ownerId), eq(sessions.id, sessionId), eq(turns.turnNo, currentTurnNo),
      )).get()
    },
    occupied(states) {
      return query().where(inArray(executions.state, [...states]))
        .orderBy(asc(executions.createdAt), asc(executions.id)).all()
    },
    execution(executionId) {
      return query(true).where(eq(executions.id, executionId)).get()
    },
    listOwned(ownerId, workspaceId, after, limit, query, filter) {
      const boundary = after && or(lt(tasks.updatedAt, after.task.updatedAt),
        and(eq(tasks.updatedAt, after.task.updatedAt), lt(tasks.id, after.task.id)))
      return searchQuery(query, filter).where(and(
        eq(tasks.ownerId, ownerId), eq(tasks.workspaceId, workspaceId), eq(turns.turnNo, currentTurnNo),
        boundary, matchesQuery(query), matchesFilter(filter),
      )).orderBy(desc(tasks.updatedAt), desc(tasks.id)).limit(limit).all()
    },
    listRecentOwned(ownerId, after, limit, query, filter) {
      const boundary = after && or(lt(tasks.updatedAt, after.task.updatedAt),
        and(eq(tasks.updatedAt, after.task.updatedAt), lt(tasks.id, after.task.id)))
      return searchQuery(query, filter).where(and(
        eq(tasks.ownerId, ownerId), eq(turns.turnNo, currentTurnNo), boundary,
        matchesQuery(query), matchesFilter(filter),
      )).orderBy(desc(tasks.updatedAt), desc(tasks.id)).limit(limit).all()
    },
    countOwned(ownerId, workspaceId, query, filter) {
      return countScoped(query, [
        eq(tasks.ownerId, ownerId), eq(tasks.workspaceId, workspaceId), eq(turns.turnNo, currentTurnNo),
      ], filter)?.value ?? 0
    },
    countRecentOwned(ownerId, query, filter) {
      return countScoped(query, [
        eq(tasks.ownerId, ownerId), eq(turns.turnNo, currentTurnNo),
      ], filter)?.value ?? 0
    },
    listQueuedOwned(ownerId, workspaceId) {
      return query().where(and(
        eq(tasks.ownerId, ownerId), eq(tasks.workspaceId, workspaceId), eq(turns.turnNo, currentTurnNo),
        eq(executions.state, 'Queued'),
      )).orderBy(asc(executions.createdAt), asc(executions.id)).all()
    },
    nextQueued(after) {
      const boundary = after && or(gt(executions.createdAt, after.execution.createdAt),
        and(eq(executions.createdAt, after.execution.createdAt), gt(executions.id, after.execution.id)))
      // FIFO order: created_at, id. Dynamic priority is reserved to be prepended to this ordering key.
      return query().where(and(eq(executions.state, 'Queued'), eq(commands.phase, 'pending'), boundary))
        .orderBy(asc(executions.createdAt), asc(executions.id)).get()
    },
  }
}
