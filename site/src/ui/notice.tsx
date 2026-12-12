import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

export interface NoticeProps {
  tone?: 'neutral' | 'warning' | 'brand'
  title?: ReactNode
  children?: ReactNode
  className?: string
}

const tones = {
  neutral: 'border-line bg-white/75 text-ink-3 backdrop-blur-md',
  warning: 'border-warn/25 bg-warn/10 text-warn-ink',
  brand: 'border-brand/25 bg-brand-soft text-brand-ink',
} as const

/** A plain bordered notice for warnings and "coming soon" panels. */
export function Notice({ tone = 'neutral', title, children, className }: NoticeProps) {
  return (
    <div
      className={cn('rounded-md border px-4 py-3', tones[tone], className)}
      role={tone === 'warning' ? 'status' : undefined}
    >
      {title ? <p className="text-meta font-medium">{title}</p> : null}
      {children ? <div className={cn('text-meta leading-6', title && 'mt-1')}>{children}</div> : null}
    </div>
  )
}
