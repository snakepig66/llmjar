/**
 * 分享者渠道编辑抽屉 · 渠道评价只读列表。
 *
 * 读取 /marketplace/seller/listings/:id/reviews 的分页结果（可见 + 已隐藏），
 * 买家只以匿名代号出现；隐藏由运营处理，卖家这里只读。空态、加载与失败
 * 重试都在区块内完成，不影响抽屉其他区块的保存。
 */

import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  CodeAssistant,
  Empty,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@/ui'
import { AsyncError, Skeleton } from '@/features/seller/components'
import { sellerErrorMessage } from '@/features/seller/errors'

import { sellerListingReviewsQuery } from '../api'
import { ReviewImages } from './ReviewImages'
import { RatingStars } from './Rating'

const page = copy.pages.sellerListingEdit.reviews
const PAGE_SIZE = 5

export interface SellerListingReviewsPanelProps {
  listingId: number
}

export function SellerListingReviewsPanel(props: SellerListingReviewsPanelProps) {
  const [pageNo, setPageNo] = useState(1)
  const reviews = useQuery(
    sellerListingReviewsQuery(props.listingId, pageNo, PAGE_SIZE),
  )

  useEffect(() => {
    setPageNo(1)
  }, [props.listingId])

  const items = reviews.data?.items ?? []
  const total = reviews.data?.total ?? 0
  const hasHidden = items.some((review) => review.status === 'hidden')

  if (reviews.isPending) {
    return (
      <div
        role="status"
        aria-label={page.list.loading}
        aria-busy="true"
        className="space-y-2"
      >
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    )
  }

  if (reviews.isError) {
    return (
      <AsyncError
        title={page.list.loadError}
        reason={sellerErrorMessage(reviews.error)}
        onRetry={() => void reviews.refetch()}
        retryLabel={page.list.retry}
      />
    )
  }

  if (items.length === 0) {
    return (
      <Empty
        title={page.list.emptyTitle}
        reason={page.list.emptyReason}
        next={page.list.emptyNext}
      />
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <span className="text-caption tabular-nums text-ink-3">
          {page.list.count(total)}
        </span>
      </div>

      <Table minWidth={520} size="compact">
        <TableHead>
          <TableRow interactive={false}>
            <TableHeaderCell>{page.list.columns.buyer}</TableHeaderCell>
            <TableHeaderCell>{page.list.columns.rating}</TableHeaderCell>
            <TableHeaderCell>{page.list.columns.content}</TableHeaderCell>
            <TableHeaderCell>{page.list.columns.status}</TableHeaderCell>
            <TableHeaderCell>{page.list.columns.createdAt}</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {items.map((review) => (
            <TableRow key={review.id} interactive={false}>
              <TableCell>
                <CodeAssistant code={review.buyer_code} />
              </TableCell>
              <TableCell>
                <RatingStars value={review.rating} showValue />
              </TableCell>
              <TableCell>
                {review.content.trim() ? (
                  <p className="max-w-[260px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                    {review.content}
                  </p>
                ) : (
                  <span className="text-meta text-ink-3">{copy.pages.reviews.noContent}</span>
                )}
                <ReviewImages images={review.images} size="sm" className="mt-1.5" />
              </TableCell>
              <TableCell>
                <Tag tone={review.status === 'hidden' ? 'warning' : 'success'} dot>
                  {review.status === 'hidden'
                    ? copy.pages.reviews.status.hidden
                    : copy.pages.reviews.status.visible}
                </Tag>
              </TableCell>
              <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                {formatDateTime(review.created_at)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {hasHidden ? (
        <p className="text-meta leading-5 text-ink-3">{page.list.hiddenNote}</p>
      ) : null}

      {total > PAGE_SIZE ? (
        <div className="flex justify-end">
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
    </div>
  )
}
