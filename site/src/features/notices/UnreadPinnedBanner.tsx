import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'

import { copy } from '@/copy'
import { useAuth } from '@/lib/auth'
import { Button, Icon } from '@/ui'

import {
  markNoticePinnedRead,
  unreadPinnedNoticesQuery,
  type SystemNotice,
} from './api'

const text = copy.pinnedNotices

/**
 * Dismissible banner for pinned notices the logged-in user has not read yet.
 *
 * The backend owns read state (`system_notice_reads` keyed by `updated_at`),
 * so acknowledging persists through reloads and a notice that gets edited
 * becomes unread again automatically. Anonymous visitors never hit the
 * authenticated endpoint, and a failed acknowledge leaves the banner in place
 * with an inline retry hint instead of blocking the page.
 */
export function UnreadPinnedBanner() {
  const { isLoggedIn } = useAuth()
  const queryClient = useQueryClient()
  const unread = useQuery({
    ...unreadPinnedNoticesQuery(),
    enabled: isLoggedIn,
  })

  const markRead = useMutation({
    mutationFn: (notice: SystemNotice) => markNoticePinnedRead(notice),
    onSuccess: async (_, notice) => {
      queryClient.setQueryData<SystemNotice[]>(
        unreadPinnedNoticesQuery().queryKey,
        (current) => (current ?? []).filter((item) => item.id !== notice.id),
      )
      await queryClient.invalidateQueries({
        queryKey: unreadPinnedNoticesQuery().queryKey,
      })
    },
  })

  const items = unread.data ?? []
  const latest = items[0]
  if (!isLoggedIn || !latest) return null

  const remaining = items.length - 1
  const pending = markRead.isPending && markRead.variables?.id === latest.id
  const failed =
    markRead.isError &&
    markRead.variables?.id === latest.id &&
    markRead.variables?.updated_at === latest.updated_at

  function acknowledge() {
    if (pending || !latest) return
    markRead.mutate(latest)
  }

  return (
    <div
      role="region"
      aria-label={text.region}
      className="border-b border-brand/20 bg-brand-soft/70"
    >
      <div className="mx-auto flex max-w-[1240px] items-start gap-3 px-4 py-2.5 sm:px-6">
        <span className="mt-0.5 shrink-0 rounded-full bg-surface/80 px-2 py-0.5 text-caption font-medium text-brand-ink">
          {text.badge}
        </span>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 whitespace-pre-line break-words text-meta leading-5 text-ink-2">
            {latest.content}
          </p>
          {failed ? (
            <p role="alert" className="mt-1 text-caption text-danger">
              {text.markReadFailed}
            </p>
          ) : null}
        </div>
        {remaining > 0 ? (
          <Link
            to="/notices"
            className="hidden shrink-0 self-center whitespace-nowrap text-caption font-medium text-brand hover:underline sm:inline"
          >
            {text.moreCount(remaining)}
          </Link>
        ) : null}
        <Link
          to="/notices"
          className="hidden shrink-0 self-center whitespace-nowrap text-meta font-medium text-brand hover:underline sm:inline"
        >
          {text.more}
        </Link>
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          loading={pending}
          onClick={acknowledge}
        >
          {text.acknowledge}
        </Button>
        <button
          type="button"
          onClick={acknowledge}
          disabled={pending}
          aria-label={text.close}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-surface/80 hover:text-ink disabled:pointer-events-none disabled:opacity-50"
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  )
}
