import type { KeyboardEventHandler, ReactNode, RefObject } from 'react'
import { Loader2, Send, Square } from 'lucide-react'
import { cn } from '../lib/utils.js'

interface ComposerProps {
  id: string
  inputRef?: RefObject<HTMLTextAreaElement | null>
  value: string
  placeholder?: string
  ariaLabel?: string
  describedBy?: string
  className?: string
  toolbar?: ReactNode
  footer?: ReactNode
  canSubmit: boolean
  sending?: boolean
  // When present, the primary control stops the active answer instead of sending a new message.
  stop?: { label?: string; busy?: boolean; onStop(): void } | undefined
  onValueChange(value: string): void
  onSubmit(): void
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>
}

export function Composer({
  id, inputRef, value, placeholder = '输入你的问题或需求...', ariaLabel = '任务输入区', describedBy, className,
  toolbar, footer, canSubmit, sending = false, stop, onValueChange, onSubmit, onKeyDown,
}: ComposerProps) {
  const submitEnabled = canSubmit && !stop
  const label = stop ? (stop.busy ? '正在停止…' : stop.label ?? '停止生成') : sending ? '提交中…' : '发送'
  return (
    <section aria-label={ariaLabel} className={cn('workbench-composer px-3 py-3 sm:px-5', className)}>
      <div className="mx-auto max-w-3xl">
        <form
          className="rounded-2xl border border-border bg-background px-4 pt-4 pb-3 shadow-[0_1px_3px_rgba(20,25,35,0.04)]"
          onSubmit={event => {
            event.preventDefault()
            if (submitEnabled) onSubmit()
          }}
        >
          <textarea
            id={id}
            ref={inputRef}
            rows={2}
            value={value}
            aria-label={placeholder}
            aria-describedby={describedBy}
            placeholder={placeholder}
            className="block min-h-16 w-full resize-none bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
            onChange={event => onValueChange(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {toolbar}
            <button
              type={stop ? 'button' : 'submit'}
              disabled={stop ? stop.busy : !submitEnabled}
              aria-label={label}
              title={label}
              onClick={stop?.onStop}
              className={cn(
                'ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed',
                stop || submitEnabled ? 'bg-primary text-primary-foreground hover:bg-primary-hover' : 'bg-muted text-muted-foreground',
              )}
            >
              {stop
                ? stop.busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Square size={14} fill="currentColor" aria-hidden />
                : sending ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Send size={16} aria-hidden />}
              <span className="sr-only">{label}</span>
            </button>
          </div>
        </form>
        {footer}
      </div>
    </section>
  )
}
