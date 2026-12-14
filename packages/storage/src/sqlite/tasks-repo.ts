import { and, asc, desc, eq, gt, lt, notExists, or, sql } from 'drizzle-orm'
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { alias } from 'drizzle-orm/sqlite-core'
import { deliverySummarySchema } from '@mofang/contracts/public'
import type { LocalTransaction } from '@mofang/platform-core/dependencies'
import { deliveryItems } from './schema/delivery.js'
import { events } from './schema/events.js'
import { commands, executions, sessions, snapshots } from './schema/execution.js'
import { tasks } from './schema/tasks.js'

const spec = alias(snapshots, 'fixed_spec')
const context = alias(snapshots, 'fixed_context')
const environment = alias(snapshots, 'last_environment')
const history = alias(snapshots, 'environment_history')
const occupied = alias(executions, 'occupied')

const commandPhase = { Queued: 'pending', Preparing: 'claimed', Starting: 'sending', Cancelled: 'voided', Failed: 'voided' }
const taskResult = { Queued: 'pending', Preparing: 'pending', Starting: 'pending', Cancelled: 'cancelled', Failed: 'execution_failed' } as const

export function createTasksRepo(database: () => BetterSQLite3Database): LocalTransaction['tasks'] {
  function query() {
    return database().select({
      task: tasks, session: sessions, execution: executions, start: commands, eventId: events.id,
      specJson: spec.contentJson, contextJson: context.contentJson, environmentJson: environment.contentJson,
    }).from(tasks)
      .innerJoin(sessions, eq(sessions.taskId, tasks.id))
      .innerJoin(executions, eq(executions.taskId, tasks.id))
      .innerJoin(commands, and(eq(commands.executionId, executions.id), eq(commands.kind, 'start')))
      .innerJoin(events, and(eq(events.sessionId, sessions.id), eq(events.sequence, sessions.lastSequence)))
      .innerJoin(spec, and(eq(spec.executionId, executions.id), eq(spec.kind, 'spec'), eq(spec.sequence, 1)))
      .innerJoin(context, and(eq(context.executionId, executions.id), eq(context.kind, 'context'), eq(context.sequence, 1)))
      .innerJoin(environment, and(eq(environment.executionId, executions.id), eq(environment.kind, 'environment'),
        eq(environment.sequence, sql<number>`(select max(${history.sequence}) from ${snapshots} as ${sql.identifier('environment_history')}
          where ${history.executionId} = ${executions.id} and ${history.kind} = 'environment')`)))
  }

  return {
    add({ sessionId, executionId, commandId, eventId, snapshots: fixedSnapshots, deliveries, ...task }) {
      const db = database()
      const now = task.acceptedAt
      db.insert(tasks).values({ ...task, updatedAt: now }).run()
      db.insert(sessions).values({ id: sessionId, taskId: task.id, lastSequence: 1, createdAt: now }).run()
      db.insert(executions).values({ id: executionId, taskId: task.id, sessionId, createdAt: now }).run()
      db.insert(snapshots).values(fixedSnapshots.map(snapshot => ({ ...snapshot, executionId, sequence: 1, capturedAt: now }))).run()
      db.insert(deliveryItems).values(deliveries.map(item => ({ ...item, taskId: task.id, minCount: 1, maxCount: 1 }))).run()
      db.insert(events).values({
        id: eventId, sessionId, executionId, sequence: 1, taskRevision: 1, eventType: 'task.accepted', source: 'platform',
        sourceKey: eventId, payloadJson: JSON.stringify({ execution_state: 'Queued' }), occurredAt: now, receivedAt: now,
      }).run()
      db.insert(commands).values({
        id: commandId, executionId, kind: 'start', dedupeKey: 'initial', payloadJson: '{}', createdAt: now,
      }).run()
    },
    findOwned(ownerId, taskId) {
      return query().where(and(eq(tasks.ownerId, ownerId), eq(tasks.id, taskId))).get()
    },
    listOwned(ownerId, workspaceId, after, limit) {
      const boundary = after && or(lt(tasks.updatedAt, after.task.updatedAt),
        and(eq(tasks.updatedAt, after.task.updatedAt), lt(tasks.id, after.task.id)))
      return query().where(and(eq(tasks.ownerId, ownerId), eq(tasks.workspaceId, workspaceId), boundary))
        .orderBy(desc(tasks.updatedAt), desc(tasks.id)).limit(limit).all()
    },
    deliveries(taskId) {
      const rows = database().select({ key: deliveryItems.itemKey, required: deliveryItems.required, status: deliveryItems.status })
        .from(deliveryItems).where(eq(deliveryItems.taskId, taskId)).orderBy(asc(deliveryItems.itemKey)).all()
      return rows.map(row => deliverySummarySchema.parse(row))
    },
    nextQueued(after, now) {
      const db = database()
      const boundary = after && or(gt(executions.createdAt, after.execution.createdAt),
        and(eq(executions.createdAt, after.execution.createdAt), gt(executions.id, after.execution.id)))
      const noOccupant = notExists(db.select({ id: occupied.id }).from(occupied).where(sql`${occupied.state} in
        ('Preparing','Starting','Running','WaitingApproval','Interrupting','Recovering','Unknown','NeedsAttention','Finalizing')`))
      const notCooling = sql`coalesce(julianday(json_extract(${environment.contentJson}, '$.queue_wait.cooldown_until'))
        <= julianday(${new Date(now).toISOString()}), 1)`
      return query().where(and(eq(executions.state, 'Queued'), eq(commands.phase, 'pending'), noOccupant, boundary, notCooling))
        .orderBy(asc(executions.createdAt), asc(executions.id)).get()
    },
    change(current, change) {
      const { task, execution, session, start } = current
      const { state, now, eventId } = change
      const db = database()
      const revision = task.revision + 1
      const executionRevision = execution.revision + 1
      const sequence = session.lastSequence + 1
      const result = taskResult[state]
      const terminal = state === 'Cancelled' || state === 'Failed'
      const changed = db.update(executions).set({
        state, revision: executionRevision, finishedAt: terminal ? now : null,
        failurePhase: state === 'Failed' ? 'preparation' : null, errorCode: state === 'Failed' ? change.errorCode : null,
      }).where(and(eq(executions.id, execution.id), eq(executions.revision, execution.revision),
        eq(executions.state, execution.state))).run()
      const command = db.update(commands).set({ phase: commandPhase[state], revision: executionRevision,
        generation: state === 'Starting' ? change.generation : null,
      }).where(and(eq(commands.id, start.id), eq(commands.phase, start.phase))).run()
      const projection = db.update(tasks).set({ revision, result, updatedAt: now })
        .where(and(eq(tasks.id, task.id), eq(tasks.revision, task.revision))).run()
      const cursor = db.update(sessions).set({ lastSequence: sequence })
        .where(and(eq(sessions.id, session.id), eq(sessions.lastSequence, session.lastSequence))).run()
      if ([changed, command, projection, cursor].some(write => write.changes !== 1)) throw new Error('Stale task transition')
      if (state === 'Queued' && change.snapshot) {
        db.insert(snapshots).values({ ...change.snapshot, executionId: execution.id, kind: 'environment',
          sequence, capturedAt: now }).run()
      }
      db.insert(events).values({
        id: eventId, sessionId: session.id, executionId: execution.id, sequence, taskRevision: revision,
        eventType: 'execution.state_changed', source: 'platform', sourceKey: eventId,
        payloadJson: JSON.stringify({ execution_state: state, task_result: result }), occurredAt: now, receivedAt: now,
      }).run()
    },
  }
}
