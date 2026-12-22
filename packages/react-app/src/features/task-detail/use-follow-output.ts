// React binding for middle-column scroll following: pins scrollTop synchronously before paint so
// streamed content never outruns the viewport, and pauses only on a real user scroll-up.
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { isFollowWrite, nextFollowState } from './follow-output.js'

export interface FollowOutputOptions {
  containerRef: RefObject<HTMLDivElement | null>
  /** Changes on task or turn switch reset the following state. */
  resetKey: string
  /** Changes whenever streamed answer or status content grows. */
  contentKey: number | string
}

export function useFollowOutput({ containerRef, resetKey, contentKey }: FollowOutputOptions): void {
  const followingRef = useRef(true)
  const expectedTopRef = useRef<number | null>(null)

  const setFollow = useCallback((next: boolean) => {
    followingRef.current = next
  }, [])

  // Read back the landed scrollTop after the write: the browser clamps to scrollHeight - clientHeight
  // and may round fractional pixels, so this is the exact baseline of our own follow write.
  const pinToBottom = useCallback(() => {
    const container = containerRef.current
    if (!container) return
    container.scrollTop = container.scrollHeight
    expectedTopRef.current = container.scrollTop
  }, [containerRef])

  useLayoutEffect(() => {
    followingRef.current = true
    pinToBottom()
  }, [pinToBottom, resetKey])

  useLayoutEffect(() => {
    if (followingRef.current) pinToBottom()
  }, [contentKey, pinToBottom])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const onScroll = () => {
      const metrics = {
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
      }
      // A follow write lands at its recorded baseline; ignore that echo so clamp and layout
      // adjustments never look like the user scrolling away from the bottom.
      if (followingRef.current && isFollowWrite(metrics.scrollTop, expectedTopRef.current)) return
      setFollow(nextFollowState(followingRef.current ? 'following' : 'paused', metrics) === 'following')
    }
    const onUserScrollInput = () => setFollow(false)
    container.addEventListener('scroll', onScroll, { passive: true })
    container.addEventListener('wheel', onUserScrollInput, { passive: true })
    container.addEventListener('touchmove', onUserScrollInput, { passive: true })
    // ResizeObserver tracks height changes of direct children; rebind when children are replaced
    // (e.g. TaskCanvas -> TaskConversation) so newly mounted content is observed as well.
    const observer = new ResizeObserver(() => {
      if (followingRef.current) pinToBottom()
    })
    const observeChildren = () => {
      observer.disconnect()
      observer.observe(container)
      for (const child of container.children) observer.observe(child)
    }
    observeChildren()
    const mutations = new MutationObserver(observeChildren)
    mutations.observe(container, { childList: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      container.removeEventListener('wheel', onUserScrollInput)
      container.removeEventListener('touchmove', onUserScrollInput)
      mutations.disconnect()
      observer.disconnect()
    }
  }, [containerRef, pinToBottom, setFollow])
}
