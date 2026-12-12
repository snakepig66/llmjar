import { cn } from '@/lib/cn'

export interface SkeletonProps {
  className?: string
}

/**
 * Pulsing placeholder block. One recipe for the whole site: `--color-skeleton`
 * is a hair darker than a card's white surface, so a loading panel is visible
 * on `.card`, `.glass` and `.glass-inset` alike (the old `bg-white/80` blocks
 * were invisible on white cards).
 */
export function Skeleton({ className }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cn('animate-pulse rounded-sm bg-skeleton motion-reduce:animate-none', className)}
    />
  )
}

export interface StatSkeletonProps {
  className?: string
}

/** Label + big number + hint, the shape of `Stat`. */
export function StatSkeleton({ className }: StatSkeletonProps) {
  return (
    <div className={cn('min-w-0', className)} aria-hidden="true">
      <Skeleton className="h-3.5 w-16" />
      <Skeleton className="mt-2 h-6 w-28" />
      <Skeleton className="mt-2 h-3 w-20" />
    </div>
  )
}

export interface TableSkeletonProps {
  rows?: number
  columns?: number
  className?: string
}

/** Body rows of a table that has not loaded yet. */
export function TableSkeleton({ rows = 5, columns = 5, className }: TableSkeletonProps) {
  return (
    <div className={cn('space-y-2 border-t border-line pt-3', className)} aria-hidden="true">
      {Array.from({ length: rows }, (_, row) => (
        <div
          key={row}
          className="grid gap-3"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: columns }, (_, column) => (
            <Skeleton key={column} className="h-4" />
          ))}
        </div>
      ))}
    </div>
  )
}
