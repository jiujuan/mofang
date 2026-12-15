import { createHash } from 'node:crypto'
import {
  parseWorkerCommand, workerProgressSchema, workerReportSchema, workerResponseSchema,
  type RuntimeEvidence, type WorkerCommand, type WorkerProgress, type WorkerReport, type WorkerResponse, type WorkerRunState,
} from '@mofang/contracts/internal'
import { probePiCatalog } from '../adapters/pi-rpc/magpie-probe.js'
import { createPiExecution } from '../adapters/pi-rpc/pi-execution.js'

type Start = Extract<WorkerCommand, { command: 'start' }>
type Interrupt = Extract<WorkerCommand, { command: 'interrupt' }>
type ExecutionCommand = Extract<WorkerCommand, { execution_id: string }>
type FailureCode = Extract<WorkerResponse, { ok: false }>['code']
type Diagnostics = NonNullable<WorkerReport['diagnostics']>

interface Run {
  control: ReturnType<typeof createPiExecution> | undefined
  revision: number
  start: Pick<Start, 'command_id' | 'execution_id'>
  interrupt?: Interrupt
  state: WorkerRunState
  observedAt: string | null
  diagnostics: Diagnostics
  sequence: number
  done: boolean
}

function executionRef(command: ExecutionCommand) {
  return { execution_id: command.execution_id, revision: command.revision }
}

function unconfirmed(reason: Extract<RuntimeEvidence, { outcome: 'unknown' }>['reason'], at: string | null): WorkerRunState {
  return { state: 'unknown', last_trusted_at: at, evidence: { outcome: 'unknown', evidence: 'unconfirmed', reason } }
}

export function createPiWorker(generation: string, send: (report: WorkerReport) => void, {
  probe = probePiCatalog, execution, clock = Date.now, onProgress,
}: {
  probe?: typeof probePiCatalog
  execution?: Parameters<typeof createPiExecution>[2]
  clock?: () => number
  onProgress?: (progress: WorkerProgress) => void
} = {}) {
  let current: Run | undefined
  let stopping: Promise<boolean> | undefined
  let exitUnconfirmed = false
  const started = new Set<string>()
  const receipts = new Map<string, { digest: string; response: Promise<WorkerResponse> }>()

  function publish(run: Run, command: ExecutionCommand, state: WorkerRunState) {
    const occurredAt = new Date(clock()).toISOString()
    run.state = state
    if (state.state !== 'unknown') run.observedAt = occurredAt
    send(workerReportSchema.parse({
      kind: 'worker.report', version: 1, generation, command_id: command.command_id, ...executionRef(command),
      source_key: run.start.command_id + '-' + ++run.sequence, occurred_at: occurredAt, run: state,
      ...(run.diagnostics.length ? { diagnostics: run.diagnostics } : {}),
    }))
  }

  function close() {
    stopping ??= (async () => {
      const result = await current?.control?.close()
      return result?.ownedExit ?? !exitUnconfirmed
    })()
    return stopping
  }

  async function execute(command: WorkerCommand): Promise<WorkerResponse> {
    const fields = {
      kind: 'worker.response' as const, version: 1 as const, generation, command_id: command.command_id, command: command.command,
      ...('execution_id' in command ? executionRef(command) : {}),
    }
    const reply = (body: Record<string, unknown>) => workerResponseSchema.parse({ ...fields, ...body })
    const failed = (code: FailureCode) => reply({ ok: false, code })
    if (command.command === 'close') return await close() ? reply({ ok: true, disposition: 'closed' }) : failed('runtime_error')
    if (command.command === 'probe') return stopping ? failed('invalid_state') : reply({ ok: true, ...await probe() })
    if (command.command === 'start') {
      if (stopping || exitUnconfirmed || (current && !current.done) || started.has(command.execution_id)) return failed('invalid_state')
      started.add(command.execution_id)
      let progressSequence = 0
      const control = createPiExecution(command, state => publish(run, command, { state }), {
        ...execution,
        ...(onProgress ? {
          onProgress(channel, delta) {
            try {
              onProgress(workerProgressSchema.parse({
                kind: 'worker.progress', version: 1, generation, command_id: command.command_id,
                execution_id: command.execution_id, revision: command.revision,
                source_key: command.command_id + '-p' + ++progressSequence,
                occurred_at: new Date(clock()).toISOString(), channel, delta,
              }))
            } catch {
              // Progress is optional; malformed previews must not disturb the run.
            }
          },
        } : {}),
      })
      const run: Run = {
        control, start: { command_id: command.command_id, execution_id: command.execution_id }, revision: command.revision, sequence: 0,
        state: { state: 'preparing' }, observedAt: null, diagnostics: [], done: false,
      }
      current = run
      publish(run, command, run.state)
      void control.done.then(({ evidence, ownedExit, diagnostics }) => {
        run.done = true
        run.control = undefined
        exitUnconfirmed = !ownedExit
        run.diagnostics = diagnostics
        const state: WorkerRunState = !ownedExit ? unconfirmed('identity_unconfirmed', run.observedAt)
          : evidence.outcome === 'unknown' ? unconfirmed(evidence.reason, run.observedAt) : { state: 'finished', evidence }
        publish(run, evidence.outcome === 'interrupted' && run.interrupt ? run.interrupt : command, state)
      }).catch(() => {
        // A closed transport may reject publication after resources have already been released.
      })
      return reply({ ok: true, disposition: 'accepted' })
    }
    if (command.command === 'inspect' && command.previous_generation && command.previous_generation !== generation) {
      return reply({ ok: true, run: unconfirmed('identity_unconfirmed', null) })
    }
    const run = current
    if (!run || run.start.execution_id !== command.execution_id) return failed('execution_mismatch')
    if (command.revision < run.revision) return failed('stale_revision')
    if (command.command === 'inspect') {
      return reply({ ok: true, run: run.state, ...(run.diagnostics.length ? { diagnostics: run.diagnostics } : {}) })
    }
    if (run.done || run.interrupt || stopping) return failed('invalid_state')
    const accepted = run.control?.interrupt(command.command_id)
    if (!accepted) return failed('invalid_state')
    run.interrupt = command
    run.revision = command.revision
    publish(run, command, { state: 'interrupting' })
    return await accepted ? reply({ ok: true, disposition: 'accepted' }) : failed('runtime_error')
  }

  async function handle(raw: unknown) {
    const command = parseWorkerCommand(raw, generation)
    if (!command) return
    if (command.command === 'probe' || command.command === 'inspect') return execute(command)
    const digest = createHash('sha256').update(JSON.stringify(command)).digest('hex')
    const prior = receipts.get(command.command_id)
    if (prior) {
      if (prior.digest === digest) return prior.response
      return workerResponseSchema.parse({
        kind: 'worker.response', version: 1, generation, command_id: command.command_id, command: command.command,
        ...('execution_id' in command ? executionRef(command) : {}), ok: false, code: 'invalid_state',
      })
    }
    const response = execute(command)
    receipts.set(command.command_id, { digest, response })
    return response
  }

  return { handle, close }
}
