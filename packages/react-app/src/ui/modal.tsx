import { useLayoutEffect, useRef } from 'react'
import type { CSSProperties, ReactNode } from 'react'

interface ModalProps {
  labelId: string
  className: string
  style?: CSSProperties | undefined
  children: ReactNode
  onClose(): void
}

export function Modal({ labelId, className, style, children, onClose }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const trigger = document.activeElement
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    return () => {
      dialog.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className={className}
      style={style}
      aria-labelledby={labelId}
      onCancel={event => {
        event.preventDefault()
        onClose()
      }}
    >
      {children}
    </dialog>
  )
}
