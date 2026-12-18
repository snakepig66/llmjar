/**
 * 模型详情页公开评价区：分页读取 /square/models/:model/reviews，匿名展示。
 * 空态、加载与失败（可重试）都由这里自己承载，不拖垮详情页其余内容。
 */

import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import { Empty, Pagination, Skeleton } from '@/ui'
import { QueryError } from '@/features/market/query-error'

import { publicModelReviewsQuery } from '../api'
import { ReviewImages } from './ReviewImages'
import { RatingStars } from './Rating'

const page = copy.pages.modelDetail.reviews
const PAGE_SIZE = 5

export interface ModelReviewsSectionProps {
  model: string
}

export function ModelReviewsSection(props: ModelReviewsSectionProps) {
  const [pageNo, setPageNo] = useState(1)
  const reviews = useQuery(publicModelReviewsQuery(props.model, pageNo, PAGE_SIZE))

  useEffect(() => {
    setPageNo(1)
  }, [props.model])

  const data = reviews.data
  const items = data?.items ?? []
  const total = data?.total ?? 0

  return (
    <section
      aria-label={page.title}
      className="glass glass-lift rounded-lg p-6 sm:p-8"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-h2 font-semibold tracking-tight text-ink">{page.title}</h2>
        {data ? (
          <span className="text-meta tabular-nums text-ink-3">{page.count(total)}</span>
        ) : null}
      </div>
      <p className="mt-1 text-meta leading-5 text-ink-3">{page.lead}</p>

      <div className="mt-4">
        {reviews.isPending ? (
          <div
            role="status"
            aria-busy="true"
            aria-label={page.loading}
            className="space-y-3"
          >
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-2 w-24" />
          </div>
        ) : reviews.isError ? (
          <QueryError
            title={page.loadError}
            reason={page.loadErrorReason}
            onRetry={() => void reviews.refetch()}
            retrying={reviews.isFetching}
          />
        ) : items.length === 0 ? (
          <Empty
            title={page.emptyTitle}
            reason={page.emptyReason}
            next={page.emptyNext}
          />
        ) : (
          <>
            <ul className="divide-y divide-line">
              {items.map((review) => (
                <li key={review.id} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="text-body font-medium text-ink">
                      {review.buyer_name || copy.pages.reviews.anonymousBuyer}
                    </span>
                    {review.buyer_code ? (
                      <span className="font-mono text-caption text-ink-3">
                        {page.buyerCode(review.buyer_code)}
                      </span>
                    ) : null}
                    <RatingStars value={review.rating} showValue />
                    <time
                      dateTime={review.created_at}
                      className="ml-auto whitespace-nowrap text-meta tabular-nums text-ink-3"
                    >
                      {formatDateTime(review.created_at)}
                    </time>
                  </div>
                  {review.content.trim() ? (
                    <p className="mt-2 whitespace-pre-wrap break-words text-body leading-6 text-ink-2">
                      {review.content}
                    </p>
                  ) : null}
                  <ReviewImages images={review.images} className="mt-3" />
                </li>
              ))}
            </ul>
            {total > PAGE_SIZE ? (
              <div className="mt-5 flex justify-end">
                <Pagination
                  compact
                  page={pageNo}
                  pageSize={PAGE_SIZE}
                  total={total}
                  onPageChange={setPageNo}
                  ariaLabel={page.paginationAria}
                />
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  )
}
