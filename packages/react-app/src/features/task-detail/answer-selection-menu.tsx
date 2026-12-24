// Answer selection context menu: right-click on a text selection inside an AI answer to copy it
// to the clipboard and append it to the composer. Selection validation stays here, popup mechanics in ContextMenu.
import { useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Copy } from 'lucide-react'
import { useClipboardText } from '../../state/clipboard-text.js'
import { ContextMenu, type ContextMenuAction, type ContextMenuPoint } from '../../ui/context-menu.js'

interface AnswerSelectionMenuProps {
  children: ReactNode
  onCopyToComposer?: ((text: string) => void) | undefined
}

interface SelectionMenuState {
  open: boolean
  point: ContextMenuPoint
  text: string
}

const closedMenu: SelectionMenuState = { open: false, point: { x: 0, y: 0 }, text: '' }

// Returns selected text only when the whole selection lives inside the answer container.
function selectionInside(element: HTMLElement): string {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return ''
  const range = selection.getRangeAt(0)
  if (!element.contains(range.commonAncestorContainer)) return ''
  return selection.toString().trim()
}

export function AnswerSelectionMenu({ children, onCopyToComposer }: AnswerSelectionMenuProps) {
  const container = useRef<HTMLDivElement>(null)
  const { copy } = useClipboardText()
  const [menu, setMenu] = useState<SelectionMenuState>(closedMenu)

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    const element = container.current
    const text = element ? selectionInside(element) : ''
    if (!text) return
    event.preventDefault()
    setMenu({ open: true, point: { x: event.clientX, y: event.clientY }, text })
  }

  const actions: readonly ContextMenuAction[] = menu.text
    ? [{
        key: 'copy',
        label: '复制',
        icon: <Copy size={16} className="shrink-0 text-muted-foreground" aria-hidden />,
        onSelect: () => {
          const selected = menu.text
          void copy(selected)
          onCopyToComposer?.(selected)
          window.getSelection()?.removeAllRanges()
          setMenu(closedMenu)
        },
      }]
    : []

  return (
    <div ref={container} data-answer-selection onContextMenu={handleContextMenu}>
      {children}
      <ContextMenu
        marker="answer-copy"
        open={menu.open}
        point={menu.point}
        actions={actions}
        onOpenChange={open => { if (!open) setMenu(closedMenu) }}
      />
    </div>
  )
}
