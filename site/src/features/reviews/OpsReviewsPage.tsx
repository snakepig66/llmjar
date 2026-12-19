/**
 * 运营后台 · 评价审核（/console/ops/reviews，root-only）。
 *
 * 页面由两个区块组成：差评移除配置（GET/PUT /channel-review/config，成本
 * 为 0 时关闭）与评价审核列表（GET /marketplace/admin/reviews，支持按状态
 * 筛选；行内隐藏或恢复调用 /admin/reviews/:id/hide|show，成功后刷新列表并
 * 失效广场评分缓存）。买家只显示匿名代号，真实身份仍只在 root 的反查接口里。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  CodeAssistant,
  Empty,
  ModelName,
  PageHeader,
  Pagination,
  SellerId,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'
import {
  ErrorBlock,
  FilterTabs,
  PageSkeleton,
  type FilterTabOption,
} from '@/features/admin/components'
import { adminErrorMessage } from '@/features/admin/errors'
import { ReviewRemovalConfigSection } from '@/features/admin/ReviewRemovalConfigSection'

import {
  adminReviewsQuery,
  setAdminReviewVisibility,
  type AdminReview,
  type ReviewStatus,
} from './api'
import { RatingStars } from './components/Rating'
import { ReviewImages } from './components/ReviewImages'

const page = copy.pages.adminReviews
const PAGE_SIZE = 10

type StatusFilter = 'all' | ReviewStatus

const filters: readonly FilterTabOption<StatusFilter>[] = [
  { value: 'all', label: page.filters.all },
  { value: 'visible', label: page.filters.visible },
  { value: 'hidden', label: page.filters.hidden },
]

export function OpsReviewsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<StatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)
  const [pendingId, setPendingId] = useState<number | null>(null)

  const reviews = useQuery(adminReviewsQuery(status, pageNo, PAGE_SIZE))

  const moderate = useMutation({
    mutationFn: (input: { id: number; visible: boolean }) =>
      setAdminReviewVisibility(input.id, input.visible),
    onSuccess: async (_, variables) => {
      toast.show({
        title: variables.visible ? page.toast.shown : page.toast.hidden,
        tone: 'success',
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['marketplace', 'reviews'] }),
        queryClient.invalidateQueries({ queryKey: ['marketplace', 'square'] }),
      ])
      setPendingId(null)
    },
    onError: (error) => {
      setPendingId(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function changeStatus(next: StatusFilter) {
    setStatus(next)
    setPageNo(1)
  }

  function toggleVisibility(review: AdminReview) {
    const visible = review.status !== 'visible'
    setPendingId(review.id)
    moderate.mutate({ id: review.id, visible })
  }

  const items = reviews.data?.items ?? []
  const total = reviews.data?.total ?? 0

  return (
    <>
      <PageHeader title={page.title} lead={page.lead} />

      <div className="mt-5">
        <ReviewRemovalConfigSection />
      </div>

      <div className="mt-5">
        <FilterTabs
          options={filters}
          value={status}
          onChange={changeStatus}
          ariaLabel={page.filters.aria}
        />
      </div>

      {reviews.isPending ? (
        <PageSkeleton rows={6} />
      ) : reviews.isError ? (
        <ErrorBlock error={reviews.error} onRetry={() => void reviews.refetch()} />
      ) : items.length === 0 ? (
        status === 'all' ? (
          <Empty
            title={page.empty.title}
            reason={page.empty.reason}
            next={page.empty.next}
          />
        ) : (
          <Empty
            title={page.empty.filteredTitle}
            reason={page.empty.filteredReason}
            next={page.empty.filteredNext}
          />
        )
      ) : (
        <>
          <p className="mb-3 text-meta tabular-nums text-ink-3">{page.count(total)}</p>
          <Table minWidth={1260} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{page.columns.id}</TableHeaderCell>
                <TableHeaderCell>{page.columns.listing}</TableHeaderCell>
                <TableHeaderCell>{page.columns.seller}</TableHeaderCell>
                <TableHeaderCell>{page.columns.model}</TableHeaderCell>
                <TableHeaderCell>{page.columns.buyer}</TableHeaderCell>
                <TableHeaderCell>{page.columns.rating}</TableHeaderCell>
                <TableHeaderCell>{page.columns.content}</TableHeaderCell>
                <TableHeaderCell>{page.columns.images}</TableHeaderCell>
                <TableHeaderCell>{page.columns.status}</TableHeaderCell>
                <TableHeaderCell>{page.columns.time}</TableHeaderCell>
                <TableHeaderCell className="text-right">
                  {page.columns.actions}
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((review) => {
                const visible = review.status === 'visible'
                return (
                  <TableRow key={review.id} interactive={false}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      #{review.id}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      #{review.listing_id}
                    </TableCell>
                    <TableCell>
                      <SellerId id={review.seller_id} />
                    </TableCell>
                    <TableCell>
                      <ModelName model={review.model} size="sm" />
                    </TableCell>
                    <TableCell>
                      <CodeAssistant code={review.buyer_code} />
                    </TableCell>
                    <TableCell>
                      <RatingStars value={review.rating} showValue />
                    </TableCell>
                    <TableCell>
                      {review.content.trim() ? (
                        <p className="max-w-[280px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                          {review.content}
                        </p>
                      ) : (
                        <span className="text-meta text-ink-3">
                          {copy.pages.reviews.noContent}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <ReviewImages images={review.images} size="sm" />
                    </TableCell>
                    <TableCell>
                      <Tag tone={visible ? 'success' : 'warning'} dot>
                        {visible
                          ? copy.pages.reviews.status.visible
                          : copy.pages.reviews.status.hidden}
                      </Tag>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                      {formatDateTime(review.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant={visible ? 'danger' : 'primary'}
                        size="sm"
                        loading={pendingId === review.id}
                        aria-label={
                          visible
                            ? page.actions.hideLabel(review.id)
                            : page.actions.showLabel(review.id)
                        }
                        onClick={() => toggleVisibility(review)}
                      >
                        {visible ? page.actions.hide : page.actions.show}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {total > PAGE_SIZE ? (
            <Pagination
              showSummary
              page={pageNo}
              pageSize={PAGE_SIZE}
              total={total}
              onPageChange={setPageNo}
              ariaLabel={page.paginationAria}
              className="mt-4"
            />
          ) : null}
        </>
      )}
    </>
  )
}
