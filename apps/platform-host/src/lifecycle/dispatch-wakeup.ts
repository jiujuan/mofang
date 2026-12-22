// Coalesces dispatch wake signals so at most one tick runs at a time and signals arriving during
// a tick are replayed once afterwards. It holds no storage, session or scheduling logic.
export interface DispatchWakeup {
  wake(): void
  bind(run: () => Promise<void> | void): void
  dispose(): void
}

export function createDispatchWakeup(onError: (error: unknown) => void): DispatchWakeup {
  let run: (() => Promise<void> | void) | undefined
  let running = false
  let scheduled = false
  let pending = false
  let disposed = false

  function drain() {
    running = true
    pending = false
    void Promise.resolve().then(() => run?.()).catch(onError).finally(() => {
      running = false
      if (pending && !disposed) drain()
    })
  }

  function schedule() {
    if (scheduled) return
    scheduled = true
    // Deferring the decision by one microtask merges every wake from the same synchronous turn.
    void Promise.resolve().then(() => {
      scheduled = false
      if (disposed) return
      if (running) {
        pending = true
        return
      }
      drain()
    })
  }

  return {
    wake() {
      if (!disposed) schedule()
    },
    bind(next) {
      run = next
    },
    dispose() {
      disposed = true
      pending = false
      run = undefined
    },
  }
}
