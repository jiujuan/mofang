// React binding for middle-column scroll following: batches content growth into one rAF scrollTop
// write per frame and pauses as soon as the user scrolls away from the bottom.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { nextFollowState } from './follow-output.js'

export interface FollowOutputOptions {
  containerRef: RefObject<HTMLDivElement | null>
  /** Changes on task or turn switch reset the following state. */
  resetKey: string
  /** Changes whenever streamed answer or status content grows. */
  contentKey: number | string
}

export interface FollowOutput {
  following: boolean
  jumpToLatest(): void
}

export function useFollowOutput({ containerRef, resetKey, contentKey }: FollowOutputOptions): FollowOutput {
  const [following, setFollowing] = useState(true)
  const followingRef = useRef(true)
  const expectedScrollTopRef = useRef<number | null>(null)
  const frameRef = useRef<number | null>(null)

  const setFollow = useCallback((next: boolean) => {
    if (followingRef.current === next) return
    followingRef.current = next
    setFollowing(next)
  }, [])

  const scrollToBottom = useCallback(() => {
    const container = containerRef.current
    if (!container || frameRef.current !== null) return
    // Coalesce bursts of deltas into one write per frame; `auto` avoids smooth-scroll animation queues.
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null
      container.scrollTop = container.scrollHeight
      expectedScrollTopRef.current = container.scrollTop
    })
  }, [containerRef])

  useEffect(() => {
    setFollow(true)
  }, [resetKey, setFollow])

  useEffect(() => {
    if (followingRef.current) scrollToBottom()
  }, [contentKey, scrollToBottom])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const onScroll = () => {
      // Compare against the last programmatic position instead of timing a flag: a user scroll
      // that happens in the same frame as a follow write is still recognised as user intent.
      const expected = expectedScrollTopRef.current
      if (expected !== null && Math.abs(container.scrollTop - expected) <= 1) return
      expectedScrollTopRef.current = null
      const metrics = {
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
      }
      setFollow(nextFollowState(followingRef.current ? 'following' : 'paused', metrics) === 'following')
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    const observer = new ResizeObserver(() => {
      if (followingRef.current) scrollToBottom()
    })
    observer.observe(container)
    for (const child of container.children) observer.observe(child)
    return () => {
      container.removeEventListener('scroll', onScroll)
      observer.disconnect()
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    }
  }, [containerRef, scrollToBottom, setFollow])

  const jumpToLatest = useCallback(() => {
    setFollow(true)
    scrollToBottom()
  }, [scrollToBottom, setFollow])

  return { following, jumpToLatest }
}
