// Command phase taxonomy and execution-to-start-command phase mapping shared by domain plans and ports.

export const commandPhases = [
  'pending', 'claimed', 'sending', 'accepted', 'uncertain', 'voided', 'rejected', 'settled',
] as const

export type CommandPhase = typeof commandPhases[number]

export function isCommandPhase(value: string): value is CommandPhase {
  return (commandPhases as readonly string[]).includes(value)
}

export function parseCommandPhase(value: string): CommandPhase {
  if (!isCommandPhase(value)) throw new Error('Unknown command phase')
  return value
}

// Mirrors the exact mapping previously local to execution/transition.ts.
export const executionStartCommandPhase = {
  Queued: 'pending', Preparing: 'claimed', Starting: 'sending', Cancelled: 'voided',
} as const
