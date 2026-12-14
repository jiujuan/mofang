import { Button as BaseButton } from '@base-ui/react/button'
import { cn } from '../lib/utils.js'

export function Button({ className, ...props }: Omit<BaseButton.Props, 'className'> & { className?: string }) {
  return (
    <BaseButton
      className={cn('inline-flex items-center justify-center gap-2 rounded-lg border border-border bg-white px-3 py-2 text-sm text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60', className)}
      {...props}
    />
  )
}
