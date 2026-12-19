/**
 * 分享者渠道编辑抽屉 · 渠道评价列表与 SC 差评移除。
 *
 * 读取 /marketplace/seller/listings/:id/reviews 的分页结果（可见 + 已隐藏），
 * 买家只以匿名代号出现；隐藏由运营处理。运营开启差评移除后，卖家可按配置
 * 消耗 SC 隐藏自己渠道上评分不高于阈值的可见差评（每评价一次、SC 不退）。
 * 移除配置读取失败或未加载时隐藏入口（fail-closed），空态、加载与失败重试
 * 都在区块内完成，不影响抽屉其他区块的保存。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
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
  useToast,
} from '@/ui'
import { AsyncError, Skeleton } from '@/features/seller/components'
import { sellerErrorMessage } from '@/features/seller/errors'
import { formatSC } from '@/features/sc/sc'

import {
  channelReviewRemovalConfigQuery,
  removeReviewWithSC,
  sellerListingReviewsQuery,
  type SellerReview,
} from '../api'
import { reviewRemovalErrorMessage } from '../errors'
import { ReviewImages } from './ReviewImages'
import { ReviewRemovalDialog } from './ReviewRemovalDialog'
import { RatingStars } from './Rating'

const page = copy.pages.sellerListingEdit.reviews
const removalCopy = page.remove
const PAGE_SIZE = 5

export interface SellerListingReviewsPanelProps {
  listingId: number
}

export function SellerListingReviewsPanel(props: SellerListingReviewsPanelProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [pageNo, setPageNo] = useState(1)
  const [removeTarget, setRemoveTarget] = useState<SellerReview | null>(null)
  const reviews = useQuery(
    sellerListingReviewsQuery(props.listingId, pageNo, PAGE_SIZE),
  )
  const removalConfig = useQuery(channelReviewRemovalConfigQuery())

  useEffect(() => {
    setPageNo(1)
  }, [props.listingId])

  const remove = useMutation({
    mutationFn: (reviewId: number) => removeReviewWithSC(reviewId),
    onSuccess: async () => {
      setRemoveTarget(null)
      toast.show({ title: removalCopy.success, tone: 'success' })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['marketplace', 'reviews'] }),
        queryClient.invalidateQueries({ queryKey: ['marketplace', 'square'] }),
        queryClient.invalidateQueries({ queryKey: ['sc'] }),
      ])
    },
  })

  // config 仅在成功读取后才生效；未加载或失败时保持 null → 入口整体隐藏。
  const config = removalConfig.isSuccess ? removalConfig.data : null
  const removalCost = config?.sc_remove_bad_cost ?? 0
  const removalThreshold = config?.bad_rating_threshold ?? -1
  const removalEnabled = config !== null && removalCost > 0
  const removalError = remove.error ? reviewRemovalErrorMessage(remove.error) : null

  function canRemoveReview(review: SellerReview): boolean {
    return (
      removalEnabled &&
      review.status === 'visible' &&
      review.rating <= removalThreshold
    )
  }

  const items = reviews.data?.items ?? []
  const total = reviews.data?.total ?? 0
  const hasHidden = items.some((review) => review.status === 'hidden')
  const hasRemovable = items.some(canRemoveReview)

  function openRemoval(review: SellerReview) {
    if (remove.isPending) return
    remove.reset()
    setRemoveTarget(review)
  }

  function closeRemoval() {
    if (remove.isPending) return
    setRemoveTarget(null)
    remove.reset()
  }

  function confirmRemoval() {
    if (removeTarget && !remove.isPending) remove.mutate(removeTarget.id)
  }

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

      <Table minWidth={620} size="compact">
        <TableHead>
          <TableRow interactive={false}>
            <TableHeaderCell>{page.list.columns.buyer}</TableHeaderCell>
            <TableHeaderCell>{page.list.columns.rating}</TableHeaderCell>
            <TableHeaderCell>{page.list.columns.content}</TableHeaderCell>
            <TableHeaderCell>{page.list.columns.status}</TableHeaderCell>
            <TableHeaderCell>{page.list.columns.createdAt}</TableHeaderCell>
            {hasRemovable ? (
              <TableHeaderCell className="text-right">
                {page.list.columns.actions}
              </TableHeaderCell>
            ) : null}
          </TableRow>
        </TableHead>
        <TableBody>
          {items.map((review) => {
            const removable = canRemoveReview(review)
            return (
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
                {hasRemovable ? (
                  <TableCell className="text-right">
                    {removable ? (
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={remove.isPending}
                        loading={remove.isPending && removeTarget?.id === review.id}
                        aria-label={removalCopy.actionLabel(
                          review.id,
                          formatSC(removalCost),
                        )}
                        onClick={() => openRemoval(review)}
                      >
                        {removalCopy.action}
                        <span className="font-normal text-ink-3">
                          {removalCopy.actionCost(formatSC(removalCost))}
                        </span>
                      </Button>
                    ) : null}
                  </TableCell>
                ) : null}
              </TableRow>
            )
          })}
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

      <ReviewRemovalDialog
        open={removeTarget !== null}
        cost={removalCost}
        threshold={removalThreshold}
        error={removalError}
        loading={remove.isPending}
        onConfirm={confirmRemoval}
        onClose={closeRemoval}
      />
    </div>
  )
}
