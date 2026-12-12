import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

/**
 * Muted semantic tones: saturation stays low to fit the palette, but
 * warning/success/danger keep enough hue to signal state at a glance.
 * Pair with `dot` for a status marker.
 *
 * The tones are the shared `.tint-*` classes from styles.css, so a status
 * label looks the same here, in the record badges and in notices.
 */
export type TagTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger'

const tones: Record<TagTone, string> = {
  neutral: 'tint-neutral',
  brand: 'tint-brand',
  success: 'tint-ok',
  warning: 'tint-warn',
  danger: 'tint-danger',
}

export interface TagProps {
  children: ReactNode
  tone?: TagTone
  dot?: boolean
  className?: string
}

export function Tag({ children, tone = 'neutral', dot = false, className }: TagProps) {
  return (
    <span
      className={cn(
        'inline-flex h-[22px] items-center gap-1.5 rounded-full px-2.5 text-caption leading-none ring-1 ring-inset ring-[var(--tint-ring)]',
        tones[tone],
        className,
      )}
    >
      {dot ? <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}
