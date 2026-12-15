import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { cn } from '../lib/utils.js'

interface MarkdownContentProps {
  children: string
  compact?: boolean
  className?: string
}

// Renders model-authored Markdown without raw HTML, navigation or remote images.
export function MarkdownContent({ children, compact = false, className }: MarkdownContentProps) {
  const heading = compact ? 'mt-3 mb-1.5 text-xs font-semibold first:mt-0' : 'mt-5 mb-2 text-base font-semibold first:mt-0'
  const subheading = compact ? 'mt-3 mb-1 text-xs font-semibold first:mt-0' : 'mt-4 mb-1.5 text-sm font-semibold first:mt-0'
  return (
    <div className={cn('min-w-0 break-words wrap-anywhere', compact ? 'text-xs leading-relaxed' : 'text-sm leading-relaxed', className)}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          h1: ({ children }) => <h3 className={heading}>{children}</h3>,
          h2: ({ children }) => <h4 className={subheading}>{children}</h4>,
          h3: ({ children }) => <h5 className={subheading}>{children}</h5>,
          h4: ({ children }) => <h6 className={subheading}>{children}</h6>,
          h5: ({ children }) => <h6 className={subheading}>{children}</h6>,
          h6: ({ children }) => <h6 className={subheading}>{children}</h6>,
          p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
          ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5 first:mt-0 last:mb-0">{children}</ul>,
          ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5 first:mt-0 last:mb-0">{children}</ol>,
          li: ({ children }) => <li className="pl-0.5 [&>p]:my-1">{children}</li>,
          strong: ({ children }) => <strong className="font-semibold text-foreground">{children}</strong>,
          em: ({ children }) => <em className="italic">{children}</em>,
          del: ({ children }) => <del className="text-muted-foreground line-through">{children}</del>,
          blockquote: ({ children }) => (
            <blockquote className="my-3 border-l-2 border-border pl-3 text-muted-foreground">{children}</blockquote>
          ),
          hr: () => <hr className="my-4 border-border" />,
          pre: ({ children }) => (
            <pre className="my-3 overflow-x-auto rounded-lg border border-border bg-muted p-3 font-mono text-xs leading-relaxed [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-inherit">
              {children}
            </pre>
          ),
          code: ({ className: language, children }) => (
            <code className={language
              ? cn('font-mono text-xs', language)
              : 'rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]'}>{children}</code>
          ),
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">{children}</table>
            </div>
          ),
          th: ({ children }) => <th className="border border-border bg-muted px-2 py-1 font-medium">{children}</th>,
          td: ({ children }) => <td className="border border-border px-2 py-1 align-top">{children}</td>,
          a: ({ href, children }) => (
            <span className="font-medium text-primary underline decoration-primary/40 underline-offset-2" title={href}>{children}</span>
          ),
          img: ({ alt }) => <span className="text-muted-foreground">[图片{alt ? `：${alt}` : ''}]</span>,
          input: ({ checked }) => <input type="checkbox" checked={Boolean(checked)} disabled readOnly className="mr-1 align-middle" />,
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  )
}
