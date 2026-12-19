// Shared SQL fragments for latest-turn and latest-attempt task projections.
import { sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { turns } from './schema/execution.js'
import { tasks } from './schema/tasks.js'

const latestTurn = alias(turns, 'latest_turn')

export const currentTurnNo = sql<number>`(select max(${latestTurn.turnNo}) from ${turns} as ${sql.identifier('latest_turn')}
  where ${latestTurn.taskId} = ${tasks.id})`

// A turn may own several attempts; projections read the latest attempt unless an execution id is named.
export const latestAttemptOfTurn = sql<number>`(select max(attempt_history.attempt_no) from executions attempt_history
  where attempt_history.turn_id = ${turns.id})`
