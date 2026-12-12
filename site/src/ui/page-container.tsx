import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

export interface PageContainerProps {
  children: ReactNode
  className?: string
  id?: string
}

/**
 * The one public-page column: 1200px wide with the site's gutters.
 *
 * Header, footer, announcement bar and every public page go through this, so
 * the floating nav capsule lines up with the content underneath it instead of
 * sitting 20px outside it. Pass only vertical rhythm through `className`
 * (e.g. `py-12 sm:py-16`); never a second max-width.
 */
export function PageContainer({ children, className, id }: PageContainerProps) {
  return (
    <div id={id} className={cn('mx-auto w-full max-w-[1200px] px-5 sm:px-6', className)}>
      {children}
    </div>
  )
}
