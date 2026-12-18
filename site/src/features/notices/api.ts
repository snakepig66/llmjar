/**
 * System notices API.
 *
 * Backend contract (`controller/system_notice.go`, `router/api-router.go`):
 *  - GET    /notices                       -> public notice list
 *  - GET    /notices/unread-pinned         -> pinned notices the caller has not read (UserAuth)
 *  - POST   /notices/:id/pinned-read       -> mark one pinned notice read (UserAuth)
 *                                            body { updated_at } from the list row
 *  - GET    /option/system-notices         -> all notices (RootAuth)
 *  - POST   /option/system-notices         -> create (RootAuth), body { content, is_pinned }
 *  - PUT    /option/system-notices/:id     -> update (RootAuth), body { content, is_pinned }
 *  - PATCH  /option/system-notices/:id/pinned -> pin/unpin (RootAuth), body { is_pinned }
 *  - DELETE /option/system-notices/:id     -> delete (RootAuth)
 *
 * The follow-up read state is keyed by the notice version (`updated_at`): the
 * server treats a notice as unread again as soon as its `updated_at` moves.
 * The handler serializes `updated_at` as Unix seconds (`int64`), and
 * `pinned-read` decodes the same shape.
 * Rows are normalized field by field so extra backend fields (and malformed
 * payloads) never leak into component state.
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { parseApiTime } from '@/lib/time'

export interface SystemNotice {
  id: number
  content: string
  is_pinned: boolean
  /** Unix seconds; the backend bumps it on every edit or pin change. */
  updated_at: number
}

export interface SystemNoticeInput {
  content: string
  is_pinned: boolean
}

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function bool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1
}

function noticeId(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function noticeTimestamp(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed)
      return Number.isFinite(parsed) ? parsed : 0
    }
    // Tolerate an RFC 3339 timestamp if a proxy or fixture ever hands us one.
    const parsed = parseApiTime(trimmed)
    return parsed ? Math.floor(parsed.getTime() / 1000) : 0
  }
  return 0
}

export function normalizeSystemNotice(raw: unknown): SystemNotice {
  const row = record(raw)
  return {
    id: noticeId(row.id),
    content: text(row.content),
    is_pinned: bool(row.is_pinned),
    updated_at: noticeTimestamp(row.updated_at ?? row.updatedAt),
  }
}

/** Accept the bare array envelope and the common `{ items }` wrapper alike. */
function noticeRows(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  const row = record(raw)
  for (const key of ['items', 'notices', 'list']) {
    if (Array.isArray(row[key])) return row[key] as unknown[]
  }
  return []
}

/**
 * Pinned first, then newest `updated_at`. The backend already sorts, but the
 * public page promises this order even if an operator-visible list is cached
 * from a response that arrives unsorted.
 */
export function sortSystemNotices(notices: SystemNotice[]): SystemNotice[] {
  return [...notices].sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1
    if (a.updated_at !== b.updated_at) return b.updated_at - a.updated_at
    return b.id - a.id
  })
}

function parseNotices(raw: unknown): SystemNotice[] {
  const notices = noticeRows(raw)
    .map(normalizeSystemNotice)
    .filter((notice) => notice.id > 0 && notice.content.trim() !== '')
  return sortSystemNotices(notices)
}

export const publicNoticesQuery = () =>
  queryOptions({
    queryKey: ['notices', 'public'],
    queryFn: async (): Promise<SystemNotice[]> => parseNotices(await api.get<unknown>('/notices')),
    staleTime: 30_000,
  })

export const unreadPinnedNoticesQuery = () =>
  queryOptions({
    queryKey: ['notices', 'unread-pinned'],
    queryFn: async (): Promise<SystemNotice[]> =>
      parseNotices(
        await api.get<unknown>('/notices/unread-pinned', {
          // This reminder runs on public pages too: an expired session should
          // clear locally and hide the banner, not bounce the visitor to
          // /login. Console route guards own redirects for private pages.
          skipUnauthorizedHandler: true,
        }),
      ),
    staleTime: 30_000,
  })

/** Mark one pinned notice read up to the version the client last saw. */
export async function markNoticePinnedRead(notice: SystemNotice): Promise<void> {
  await api.post<unknown>(`/notices/${notice.id}/pinned-read`, {
    updated_at: notice.updated_at,
  })
}

export const adminSystemNoticesQuery = () =>
  queryOptions({
    queryKey: ['admin', 'system-notices'],
    queryFn: async (): Promise<SystemNotice[]> =>
      parseNotices(await api.get<unknown>('/option/system-notices')),
    staleTime: 15_000,
  })

export async function createSystemNotice(input: SystemNoticeInput): Promise<void> {
  await api.post<unknown>('/option/system-notices', input)
}

export async function updateSystemNotice(
  id: number,
  input: SystemNoticeInput,
): Promise<void> {
  await api.put<unknown>(`/option/system-notices/${id}`, input)
}

export async function setSystemNoticePinned(id: number, isPinned: boolean): Promise<void> {
  await api.patch<unknown>(`/option/system-notices/${id}/pinned`, { is_pinned: isPinned })
}

export async function deleteSystemNotice(id: number): Promise<void> {
  await api.delete<unknown>(`/option/system-notices/${id}`)
}
