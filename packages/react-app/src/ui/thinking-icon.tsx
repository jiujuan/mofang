// Assistant thinking icon: four interlocking rings around a center dot, matching the approved workbench design.
import type { SVGProps } from 'react'

type ThinkingIconProps = Omit<SVGProps<SVGSVGElement>, 'children'> & { size?: number }

export function ThinkingIcon({ size = 16, className, ...props }: ThinkingIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
      {...props}
    >
      <circle cx="8.6" cy="8.6" r="5.2" />
      <circle cx="15.4" cy="8.6" r="5.2" />
      <circle cx="8.6" cy="15.4" r="5.2" />
      <circle cx="15.4" cy="15.4" r="5.2" />
      <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  )
}
