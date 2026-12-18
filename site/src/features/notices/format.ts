import { copy } from '@/copy'

/**
 * The backend validates length with `utf8.RuneCountInString` (Unicode code
 * points), while JavaScript `.length` counts UTF-16 code units. Counting code
 * points here keeps the form limit identical to `SystemNoticeMaxContentLength`.
 */
export function noticeContentLength(value: string): number {
  return Array.from(value).length
}

/**
 * One-line label for a notice in buttons, confirm dialogs and switch names.
 * The full content stays in the row; this only has to identify the record.
 */
export function noticeSummary(content: string, id: number, maxLength = 28): string {
  const normalized = content.replace(/\s+/g, ' ').trim()
  if (!normalized) return copy.pages.adminNotices.summaryFallback(id)
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength)}…`
}
