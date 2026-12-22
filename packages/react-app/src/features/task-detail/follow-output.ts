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
