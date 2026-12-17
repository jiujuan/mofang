// Mofang brand mark: a compact isometric cube used in the rail and startup surfaces.
import type { SVGProps } from 'react'

export interface MofangLogoProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height'> {
  size?: number
  title?: string
}

export function MofangLogo({ size = 20, title, ...props }: MofangLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      role={title ? 'img' : undefined}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      {...props}
    >
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id="mf-ui-top" x1="12" y1="8" x2="52" y2="34" gradientUnits="userSpaceOnUse">
          <stop stopColor="#7DD3FC" />
          <stop offset="1" stopColor="#3B82F6" />
        </linearGradient>
        <linearGradient id="mf-ui-left" x1="9" y1="24" x2="32" y2="57" gradientUnits="userSpaceOnUse">
          <stop stopColor="#3B82F6" />
          <stop offset="1" stopColor="#1D4ED8" />
        </linearGradient>
        <linearGradient id="mf-ui-right" x1="55" y1="24" x2="32" y2="57" gradientUnits="userSpaceOnUse">
          <stop stopColor="#60A5FA" />
          <stop offset="1" stopColor="#1E3A8A" />
        </linearGradient>
      </defs>
      <path d="M32 7 55 20 32 33 9 20 32 7Z" fill="url(#mf-ui-top)" />
      <path d="M9 24h23v33L9 44V24Z" fill="url(#mf-ui-left)" />
      <path d="M55 24v20L32 57V24h23Z" fill="url(#mf-ui-right)" />
      <path d="M9 20l23 13 23-13M32 33v24" stroke="#0B1B33" strokeOpacity=".28" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
