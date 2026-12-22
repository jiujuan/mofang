// Pure scroll-follow decisions for the middle column. Keeping the threshold and state transition
// free of React and DOM lets programmatic scroll updates be tested without a browser window.
export const followBottomThresholdPx = 48

export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export type FollowState = 'following' | 'paused'

export function isNearBottom(
  { scrollTop, scrollHeight, clientHeight }: ScrollMetrics,
  threshold = followBottomThresholdPx,
): boolean {
  return scrollHeight - clientHeight - scrollTop <= threshold
}

export function nextFollowState(
  current: FollowState,
  metrics: ScrollMetrics,
  threshold = followBottomThresholdPx,
): FollowState {
  // Hysteresis: pause only after a clear scroll-up, resume only after returning close to the bottom.
  const effective = current === 'paused' ? Math.min(threshold, threshold / 2) : threshold
  return isNearBottom(metrics, effective) ? 'following' : 'paused'
}

// A follow write pins scrollTop to the live scrollHeight, so its actual landing position is the
// baseline for recognizing our own scroll events. Layout clamp or subpixel rounding stays within
// the tolerance; a user scroll-up moves well past it and is handled as an intent change.
export function isFollowWrite(scrollTop: number, expectedTop: number | null, tolerance = 1): boolean {
  return expectedTop !== null && Math.abs(scrollTop - expectedTop) <= tolerance
}
