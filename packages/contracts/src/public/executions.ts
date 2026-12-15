import { z } from 'zod/v4'

export const executionStateSchema = z.enum([
  'Queued', 'Preparing', 'Starting', 'Running', 'WaitingApproval', 'Interrupting',
  'Recovering', 'Unknown', 'NeedsAttention', 'Finalizing', 'Cancelled', 'Interrupted',
  'TimedOut', 'Failed', 'Succeeded',
])
export const taskResultSchema = z.enum([
  'pending', 'awaiting_input', 'cancelled', 'interrupted', 'timed_out', 'execution_failed', 'delivery_failed', 'delivered',
])
export const runtimeOutcomeSchema = z.enum(['normal', 'failed', 'interrupted', 'unknown'])
export const failurePhaseSchema = z.enum(['preparation', 'execution', 'delivery'])
