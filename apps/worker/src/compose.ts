// Worker composition root: registers the bundled engine adapters and runtime probe from explicit dependencies.
// It reads no process globals (argv, parentPort); start-worker.ts supplies the Electron parent port and temp root.
import {
  createCodexAdapter, createPiAdapter, probePiCatalog,
  type CodexExecutionDependencies, type PiExecutionDependencies, type RuntimeAdapter,
} from '@mofang/runtime/runner'
import type { PiCatalogProbe, RuntimeKind } from '@mofang/contracts/internal'

type WorkerHookKeys = 'onProgress' | 'onNativeSession' | 'requestTool' | 'reportToolEvent' | 'reportToolDenial'

export interface WorkerComposeOptions {
  /** Base directory for per-execution temp roots; an engine-specific `parent` wins over this value. */
  parent?: string
  /** Runtime capability probe reported to the Host; defaults to the bundled Pi/Codex catalog probe. */
  probe?: () => Promise<PiCatalogProbe>
  /** Pi RPC overrides (tests inject fake peers; production uses defaults). */
  pi?: Omit<PiExecutionDependencies, WorkerHookKeys>
  /** Codex App Server overrides (tests inject fake peers; production uses defaults). */
  codex?: Omit<CodexExecutionDependencies, WorkerHookKeys>
}

export interface ComposedWorker {
  probe: () => Promise<PiCatalogProbe>
  adapters: Record<RuntimeKind, RuntimeAdapter>
}

export function composeWorker({
  parent, probe = probePiCatalog, pi = {}, codex = {},
}: WorkerComposeOptions = {}): ComposedWorker {
  const piParent = pi.parent ?? parent
  const codexParent = codex.parent ?? parent
  return {
    probe,
    adapters: {
      pi: createPiAdapter({ ...pi, ...(piParent !== undefined ? { parent: piParent } : {}) }),
      codex: createCodexAdapter({ ...codex, ...(codexParent !== undefined ? { parent: codexParent } : {}) }),
    },
  }
}
