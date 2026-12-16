// 工作台栏位分隔条：负责指针拖拽、键盘调整与双击复位，只回传新宽度，不持有栏位状态。
import { useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'

const KEY_STEP = 16
const KEY_STEP_LARGE = 64

interface ResizeGripProps {
  label: string
  value: number
  min: number
  max: number
  /** 1：向右拖动增加宽度（左栏）；-1：向右拖动减少宽度（右栏）。 */
  direction: 1 | -1
  onResize(next: number): void
  onReset(): void
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

export function ResizeGrip({ label, value, min, max, direction, onResize, onReset }: ResizeGripProps) {
  const drag = useRef<{ pointerId: number, startX: number, startWidth: number } | undefined>(undefined)
  const [dragging, setDragging] = useState(false)

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: value }
    setDragging(true)
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    const next = active.startWidth + (event.clientX - active.startX) * direction
    onResize(clamp(next, min, max))
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    drag.current = undefined
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = (event.shiftKey ? KEY_STEP_LARGE : KEY_STEP) * direction
    let next: number | undefined
    if (event.key === 'ArrowLeft') next = value - step
    else if (event.key === 'ArrowRight') next = value + step
    else if (event.key === 'Home') next = min
    else if (event.key === 'End') next = max
    if (next === undefined) return
    event.preventDefault()
    onResize(clamp(next, min, max))
  }

  return (
    <div
      className="workbench-grip"
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-dragging={dragging}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onKeyDown={handleKeyDown}
      onDoubleClick={() => onReset()}
    />
  )
}
