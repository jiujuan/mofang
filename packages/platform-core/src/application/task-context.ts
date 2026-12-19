// Read-only context provenance service: authorizes the task and projects whitelisted snapshot references per turn.
import type {
  taskContextOperation, OperationInput, OperationOutput, TaskContextTurn,
} from '@mofang/contracts/public'
import type { LocalTransaction } from '../dependencies.js'
import { loadTurnContextView } from '../context/context-repo.js'
import { filterSensitiveContent } from '../context/sensitive-filter.js'
import type { LocalSession } from '../identity/local-identity.js'
import { PlatformError } from '../kernel/errors.js'
import type { TaskAcceptance, TaskAcceptanceDeps } from './task-acceptance.js'

export function createTaskContext(deps: TaskAcceptanceDeps, acceptance: TaskAcceptance) {
  const { hash } = deps
  const { forMember, ownedTask } = acceptance

  function project(tx: LocalTransaction, selection: {
    executionId: string; turnId: string; attemptNo?: number
  }): TaskContextTurn {
    const record = tx.context.snapshot(selection.executionId)
    if (!record) throw new PlatformError('INTERNAL_ERROR')
    // Reuse the validated view so digest/schema checks stay in the context module; only whitelisted fields leave here.
    const view = loadTurnContextView(tx, selection.executionId, hash)
    if (!view || view.turn_id !== selection.turnId) throw new PlatformError('INTERNAL_ERROR')
    const snapshot = view.snapshot
    const historyMessages = view.schema_version === 2 && 'history_messages' in snapshot
      ? snapshot.history_messages.map(ref => ({
        message_id: ref.message_id, turn_id: ref.turn_id, role: ref.role, sequence: ref.sequence,
      }))
      : []
    const inputRefs = view.schema_version === 2 && 'input_refs' in snapshot
      ? snapshot.input_refs.map(ref => ({
        input_id: ref.input_id, version: ref.version,
        name: filterSensitiveContent(ref.name), media_type: filterSensitiveContent(ref.media_type),
        size_bytes: ref.size_bytes, sha256: ref.sha256, expires_at: ref.expires_at,
        authorization_conclusion: 'allowed' as const,
      }))
      : []
    const artifactRefs = view.schema_version === 2 && 'artifact_refs' in snapshot
      ? snapshot.artifact_refs.map(ref => ({
        artifact_id: ref.artifact_id, turn_id: ref.turn_id, execution_id: ref.execution_id,
        name: filterSensitiveContent(ref.name), sha256: ref.sha256, availability: ref.availability,
      }))
      : []
    const authorization = view.authorization === null ? null : {
      basis: view.authorization.basis,
      auth_version: view.authorization.auth_version,
      security_epoch: view.authorization.security_epoch,
    }
    const nativeBindings = tx.context.bindings(selection.executionId).map(binding => ({
      runtime: binding.runtime,
      bound_at: new Date(binding.boundAt).toISOString(),
      ended_at: binding.endedAt === null ? null : new Date(binding.endedAt).toISOString(),
    }))
    return {
      turn_id: view.turn_id, turn_no: view.turn_no, execution_id: selection.executionId,
      ...(selection.attemptNo === undefined ? {} : { attempt_no: selection.attemptNo }),
      schema_version: view.schema_version,
      snapshot_digest: view.snapshot_digest,
      captured_at: new Date(record.capturedAt).toISOString(),
      history_messages: historyMessages,
      input_refs: inputRefs,
      artifact_refs: artifactRefs,
      authorization,
      native_bindings: nativeBindings,
    }
  }

  return {
    taskContext(session: LocalSession, input: OperationInput<typeof taskContextOperation>):
      OperationOutput<typeof taskContextOperation> {
      return forMember(session, (tx, actorId) => {
        // ownedTask checks task ownership and workspace ownership together; foreign ids stay hidden.
        ownedTask(tx, actorId, input.task_id)
        const selections: { executionId: string; turnId: string; attemptNo?: number }[] = []
        if (input.execution_id !== undefined) {
          const execution = tx.tasks.execution(input.execution_id)
          if (!execution || execution.task.id !== input.task_id || execution.task.ownerId !== actorId) {
            throw new PlatformError('RESOURCE_NOT_FOUND')
          }
          if (input.turn_id !== undefined && execution.turn.id !== input.turn_id) {
            throw new PlatformError('RESOURCE_NOT_FOUND')
          }
          selections.push({
            executionId: execution.execution.id, turnId: execution.turn.id, attemptNo: execution.execution.attemptNo,
          })
        } else {
          const turns = tx.tasks.turns(input.task_id)
          const matched = input.turn_id === undefined ? turns : turns.filter(turn => turn.id === input.turn_id)
          if (input.turn_id !== undefined && matched.length === 0) throw new PlatformError('RESOURCE_NOT_FOUND')
          for (const turn of matched) {
            if (!turn.executionId) throw new PlatformError('INTERNAL_ERROR')
            selections.push({
              executionId: turn.executionId, turnId: turn.id,
              ...(turn.attemptNo === null ? {} : { attemptNo: turn.attemptNo }),
            })
          }
        }
        return { task_id: input.task_id, turns: selections.map(selection => project(tx, selection)) }
      })
    },
  }
}
