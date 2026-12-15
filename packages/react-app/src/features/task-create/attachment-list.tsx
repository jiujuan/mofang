// Attachment list presentation: controlled input names, metadata, expiry hints and removal controls.
import { Paperclip, X } from 'lucide-react'
import type { InputRef } from '@mofang/contracts/public'
import { describeInputRef, isInputExpired } from './input-attachments.js'

interface AttachmentListProps {
  refs: readonly InputRef[]
  disabled?: boolean
  onRemove(inputId: string): void
}

export function AttachmentList({ refs, disabled, onRemove }: AttachmentListProps) {
  if (!refs.length) return null
  return (
    <ul aria-label="已添加附件" className="mt-2 space-y-1">
      {refs.map(ref => {
        const expired = isInputExpired(ref)
        return (
          <li key={ref.input_id} className="flex items-start gap-2 rounded-lg bg-muted px-2 py-1 text-xs wrap-anywhere">
            <Paperclip size={13} aria-hidden className="mt-0.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="font-medium">{ref.name}</span>
              <span className="block text-muted-foreground">{describeInputRef(ref)}{expired ? ' · 已过期，请移除后重新添加' : ''}</span>
            </span>
            <button
              type="button"
              aria-label={`移除附件 ${ref.name}`}
              title="移除附件"
              disabled={disabled}
              onClick={() => onRemove(ref.input_id)}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
            >
              <X size={13} aria-hidden />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
