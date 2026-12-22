// Streaming answer renderer: stabilizes half-written Markdown and shows a typing cursor without
// changing the underlying answer text or MarkdownContent's component mappings.
import { cn } from '../../lib/utils.js'
import { MarkdownContent } from '../../ui/markdown.js'
import { stabilizeStreamingMarkdown } from './streaming-markdown.js'

interface StreamingAnswerProps {
  children: string
  compact?: boolean
  className?: string
}

export function StreamingAnswer({ children, compact = false, className }: StreamingAnswerProps) {
  return (
    <div className={cn('min-w-0', className)}>
      <MarkdownContent compact={compact}>{stabilizeStreamingMarkdown(children, true)}</MarkdownContent>
      <span
        data-typing-cursor
        aria-hidden="true"
        className="ml-1 inline-block h-3.5 w-[2px] translate-y-0.5 bg-primary animate-pulse motion-reduce:animate-none"
      />
    </div>
  )
}
