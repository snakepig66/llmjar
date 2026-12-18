import { useQuery } from '@tanstack/react-query'

import { copy } from '@/copy'
import { QueryError } from '@/features/market/query-error'
import { formatDateTime } from '@/lib/time'
import {
  Empty,
  PageContainer,
  PageHeader,
  Skeleton,
  Tag,
} from '@/ui'

import { publicNoticesQuery } from './api'
import { NoticeText } from './NoticeText'

const page = copy.pages.notices

/**
 * Public announcements page (`/notices`). Pinned notices lead, the rest are
 * newest first; bodies are plain text with line breaks preserved.
 */
export function NoticesPage() {
  const notices = useQuery(publicNoticesQuery())
  const rows = notices.data ?? []

  return (
    <PageContainer className="py-10 sm:py-12">
      <PageHeader title={page.title} lead={page.lead} />

      <div className="mt-8">
        {notices.isPending ? (
          <div
            className="space-y-3"
            role="status"
            aria-busy="true"
            aria-label={page.loading}
          >
            {[0, 1, 2].map((index) => (
              <div key={index} className="card p-5 sm:p-6" aria-hidden="true">
                <div className="flex items-center gap-2.5">
                  <Skeleton className="h-5 w-14 rounded-full" />
                  <Skeleton className="h-3.5 w-40" />
                </div>
                <div className="mt-4 space-y-2.5">
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-4/5" />
                  <Skeleton className="h-4 w-2/3" />
                </div>
              </div>
            ))}
          </div>
        ) : notices.isError ? (
          <QueryError
            title={page.errorTitle}
            reason={page.errorReason}
            onRetry={() => void notices.refetch()}
            retrying={notices.isFetching}
          />
        ) : rows.length === 0 ? (
          <Empty title={page.emptyTitle} reason={page.emptyReason} next={page.emptyNext} />
        ) : (
          <>
            {rows.length > 1 ? (
              <p className="mb-3 text-meta tabular-nums text-ink-3">
                {page.count(rows.length)}
              </p>
            ) : null}
            <ol className="space-y-3" aria-label={page.aria}>
              {rows.map((notice) => (
                <li key={notice.id}>
                  <article className="card p-5 sm:p-6">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                      {notice.is_pinned ? (
                        <Tag tone="brand" dot>
                          {page.pinned}
                        </Tag>
                      ) : null}
                      <span className="text-meta tabular-nums text-ink-3">
                        {page.updatedAt}：{formatDateTime(notice.updated_at)}
                      </span>
                    </div>
                    <NoticeText content={notice.content} className="mt-3" />
                  </article>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
    </PageContainer>
  )
}
