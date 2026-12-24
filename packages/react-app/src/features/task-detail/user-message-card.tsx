// User question bubble with hover actions: copy the text to clipboard and append it to the composer draft.
import { useEffect, useRef, useState } from 'react'
import { Check, Copy, CornerUpLeft } from 'lucide-react'
import { useClipboardText } from '../../state/clipboard-text.js'

type Feedback = 'copy' | 'fill' | null

interface UserMessageCardProps {
  label: string
  text: string
  onCopyToComposer?: ((text: string) => void) | undefined
}

const feedbackMs = 1500
const actionButton = 'grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary'

export function UserMessageCard({ label, text, onCopyToComposer }: UserMessageCardProps) {
  const { copy } = useClipboardText()
  const [feedback, setFeedback] = useState<Feedback>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Clear the pending timer on unmount so a late timeout never updates a detached component.
  useEffect(() => () => clearTimeout(timer.current), [])

  function flash(next: Exclude<Feedback, null>) {
    clearTimeout(timer.current)
    setFeedback(next)
    timer.current = setTimeout(() => setFeedback(null), feedbackMs)
  }

  async function handleCopy() {
    try {
      await copy(text)
      flash('copy')
    } catch {
      // Clipboard failure leaves the icon unchanged so success is never misreported.
    }
  }

  function handleFill() {
    if (!onCopyToComposer) return
    onCopyToComposer(text)
    flash('fill')
  }

  return (
    <section aria-label={label} data-user-message-card className="group space-y-1">
      <p className="ml-auto w-fit max-w-[88%] rounded-xl rounded-br-sm border border-border bg-muted px-3.5 py-2.5 text-sm whitespace-pre-wrap wrap-anywhere">
        {text}
      </p>
      <div className="flex justify-end gap-1 opacity-0 transition-opacity pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-has-[:focus-visible]:opacity-100 group-has-[:focus-visible]:pointer-events-auto">
        <button
          type="button"
          data-copy-question
          onClick={event => { event.currentTarget.blur(); void handleCopy() }}
          aria-label="复制问题内容"
          title={feedback === 'copy' ? '已复制' : '复制问题内容'}
          className={actionButton}
        >
          {feedback === 'copy'
            ? <Check size={13} className="text-emerald-600" aria-hidden />
            : <Copy size={13} aria-hidden />}
        </button>
        {onCopyToComposer && (
          <button
            type="button"
            data-fill-composer
            onClick={event => { event.currentTarget.blur(); handleFill() }}
            aria-label="将问题内容填入输入框"
            title={feedback === 'fill' ? '已填入输入框' : '将问题内容填入输入框'}
            className={actionButton}
          >
            {feedback === 'fill'
              ? <Check size={13} className="text-emerald-600" aria-hidden />
              : <CornerUpLeft size={13} aria-hidden />}
          </button>
        )}
      </div>
      <span role="status" className="sr-only">
        {feedback === 'copy' ? '问题内容已复制。' : feedback === 'fill' ? '问题内容已填入输入框。' : ''}
      </span>
    </section>
  )
}
