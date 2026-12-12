import type { ReactNode, SVGProps } from 'react'

import { cn } from '@/lib/cn'

/**
 * The site's icon set, drawn on one 20×20 grid with a 1.5 stroke.
 *
 * Every icon is decorative: it inherits `currentColor` and is hidden from
 * assistive technology, so the control that owns it must carry the label.
 * Size them with the `size` prop, never with a width/height class, so stroke
 * weight stays proportional.
 */
export type IconName = 'search' | 'close' | 'chevron' | 'spinner' | 'sort' | 'arrow-right' | 'sparkle'

const PATHS: Record<IconName, ReactNode> = {
  search: (
    <>
      <circle cx="9" cy="9" r="5.5" />
      <path d="m13.2 13.2 3.8 3.8" strokeLinecap="round" />
    </>
  ),
  close: <path d="M5 5l10 10M15 5 5 15" strokeLinecap="round" />,
  chevron: <path d="m5.5 8 4.5 4.5L14.5 8" strokeLinecap="round" strokeLinejoin="round" />,
  spinner: (
    <>
      <circle cx="10" cy="10" r="7" strokeOpacity="0.25" />
      <path d="M17 10a7 7 0 0 0-7-7" strokeLinecap="round" />
    </>
  ),
  sort: <path d="m7 7 3-3 3 3M7 13l3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />,
  'arrow-right': <path d="M4.5 10h11M11.5 6l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />,
  sparkle: (
    <path
      d="M10 3.5c.4 2.9 1.6 4.1 4.5 4.5-2.9.4-4.1 1.6-4.5 4.5-.4-2.9-1.6-4.1-4.5-4.5 2.9-.4 4.1-1.6 4.5-4.5Z"
      strokeLinejoin="round"
    />
  ),
}

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
  /** Rendered width and height in pixels. Defaults to 16. */
  size?: number
  className?: string
}

export function Icon({ name, size = 16, className, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
      className={cn('shrink-0', name === 'spinner' && 'animate-spin', className)}
      {...props}
    >
      {PATHS[name]}
    </svg>
  )
}
