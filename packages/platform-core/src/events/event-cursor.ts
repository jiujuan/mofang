export interface ReplayGapPlan {
  from: number
  to: number
  reason: string
}

export interface ReplayPlan {
  startAfter: number
  leading: ReplayGapPlan[]
  unrecoverable?: ReplayGapPlan
}

export function normalizeReplayFloor(replayFloor: number, highWatermark: number): number {
  if (!Number.isInteger(replayFloor)) return 1
  return Math.max(1, Math.min(replayFloor, highWatermark + 1))
}

/**
 * Plans the replay window for a session cursor. Cursors outside the retained floor or unknown to
 * the session are unrecoverable and require the snapshot; a cursor older than the floor keeps the
 * retained events after an explicit leading gap.
 */
export function planReplay(input: {
  replayFloor: number
  highWatermark: number
  hasCursor: boolean
  cursorSequence?: number
  cursorFound: boolean
}): ReplayPlan {
  const floor = normalizeReplayFloor(input.replayFloor, input.highWatermark)
  if (input.hasCursor && (!input.cursorFound || input.cursorSequence === undefined ||
      input.cursorSequence > input.highWatermark)) {
    return {
      startAfter: input.highWatermark,
      leading: [],
      unrecoverable: {
        from: 1,
        to: Math.max(input.highWatermark, 1),
        reason: '事件游标无法恢复，请使用任务快照。',
      },
    }
  }
  const cursor = input.hasCursor ? input.cursorSequence! : 0
  if (cursor + 1 < floor) {
    return {
      startAfter: floor - 1,
      leading: [{
        from: cursor + 1,
        to: floor - 1,
        reason: '早期事件已超出保留窗口，已返回任务快照与保留期内事件。',
      }],
    }
  }
  return { startAfter: Math.max(cursor, floor - 1), leading: [] }
}
