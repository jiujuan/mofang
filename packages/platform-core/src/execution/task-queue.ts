// The single-slot queue evolved into the multi-slot scheduler; keep the historical
// export name so existing callers and tests resolve to the same implementation.
export {
  createScheduler as createTaskQueue, createScheduler, type Scheduler, type SchedulerDeps, type StartReceiver,
} from './scheduler.js'
