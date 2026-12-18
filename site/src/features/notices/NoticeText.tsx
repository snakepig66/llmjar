import type { ComponentPropsWithoutRef } from 'react'

import { cn } from '@/lib/cn'

/**
 * System notice bodies are operator-authored plain text. They render strictly
 * as a React text node (never `dangerouslySetInnerHTML`), so HTML/Markdown
 * markup appears literally; `whitespace-pre-wrap` preserves the author's
 * line breaks and `break-words` keeps long unbroken strings inside the card.
 */
export function NoticeText({
  content,
  className,
  ...props
}: { content: string; className?: string } & Omit<
  ComponentPropsWithoutRef<'p'>,
  'children'
>) {
  return (
    <p
      className={cn(
        'whitespace-pre-wrap break-words text-body leading-7 text-ink-2',
        className,
      )}
      {...props}
    >
      {content}
    </p>
  )
}
