import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

export interface FieldProps {
  label: ReactNode
  htmlFor?: string
  hint?: ReactNode
  error?: string | null
  children: ReactNode
  className?: string
}

/**
 * Label + control + hint/error. The control is the caller's `children`, so
 * every form control in the console can share one label rhythm.
 */
export function Field({ label, htmlFor, hint, error, children, className }: FieldProps) {
  return (
    <div className={cn('min-w-0', className)}>
      <label htmlFor={htmlFor} className="mb-2 block text-body font-medium text-ink">
        {label}
      </label>
      {children}
      {error ? (
        <p className="mt-1 text-meta leading-5 text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1 text-meta leading-5 text-ink-3">{hint}</p>
      ) : null}
    </div>
  )
}
