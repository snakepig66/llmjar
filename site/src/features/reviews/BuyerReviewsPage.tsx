/**
 * 买家控制台 · 我的评价（/console/reviews）。
 *
 * 上半区展示有资格评价的渠道（至少一次成功调用），下半区展示自己的评价分页
 * 列表；两处都能打开同一个评价抽屉：未评价的写新评价，已评价的预填后修改。
 * 同一渠道只有一条评价，提交由后端幂等更新。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  ModelName,
  PageHeader,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  type TagTone,
} from '@/ui'
import {
  ErrorBlock,
  Section,
  TableSkeleton,
} from '@/features/console/components/DataState'

import {
  eligibleReviewListingsQuery,
  myReviewsQuery,
  type EligibleReviewListing,
  type MyReview,
} from './api'
import { reviewErrorMessage } from './errors'
import { ReviewDrawer, type ReviewTarget } from './components/ReviewDrawer'
import { RatingStars } from './components/Rating'
import { ReviewImages } from './components/ReviewImages'

const page = copy.pages.consoleReviews
const PAGE_SIZE = 10

function eligibleStatus(item: EligibleReviewListing): { label: string; tone: TagTone } {
  if (!item.reviewed) return { label: page.status.unreviewed, tone: 'neutral' }
  if (item.review_status === 'hidden') {
    return { label: page.status.reviewedHidden, tone: 'warning' }
  }
  return { label: page.status.reviewed, tone: 'success' }
}

export function BuyerReviewsPage() {
  const [minePage, setMinePage] = useState(1)
  const [target, setTarget] = useState<ReviewTarget | null>(null)
  const [existing, setExisting] = useState<MyReview | null>(null)

  const eligible = useQuery(eligibleReviewListingsQuery())
  const mine = useQuery(myReviewsQuery(minePage, PAGE_SIZE))

  const eligibleItems = eligible.data ?? []
  const mineItems = mine.data?.items ?? []
  const mineTotal = mine.data?.total ?? 0

  function openForEligible(item: EligibleReviewListing) {
    // 同一渠道只有一条评价；优先用已加载的「我的评价」预填内容。
    const saved = mineItems.find((review) => review.listing_id === item.listing_id) ?? null
    setExisting(saved)
    setTarget({
      listingId: item.listing_id,
      model: item.model,
      label: item.label,
      vendor: item.vendor,
      reviewed: item.reviewed,
    })
  }

  function openForMine(review: MyReview) {
    setExisting(review)
    setTarget({
      listingId: review.listing_id,
      model: review.model,
      reviewed: true,
    })
  }

  function closeDrawer() {
    setTarget(null)
    setExisting(null)
  }

  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />

      <Section title={page.sections.eligible.title}>
        <p className="text-meta leading-5 text-ink-3">{page.sections.eligible.lead}</p>
        <div className="mt-4">
          {eligible.isPending ? (
            <TableSkeleton rows={3} columns={4} />
          ) : eligible.isError ? (
            <ErrorBlock
              error={eligible.error}
              message={reviewErrorMessage(eligible.error)}
              onRetry={() => void eligible.refetch()}
            />
          ) : eligibleItems.length === 0 ? (
            <Empty
              title={page.sections.eligible.emptyTitle}
              reason={page.sections.eligible.emptyReason}
              next={page.sections.eligible.emptyNext}
            />
          ) : (
            <Table minWidth={640} size="compact">
              <TableHead>
                <TableRow interactive={false}>
                  <TableHeaderCell>{page.eligibleColumns.model}</TableHeaderCell>
                  <TableHeaderCell>{page.eligibleColumns.channel}</TableHeaderCell>
                  <TableHeaderCell numeric>{page.eligibleColumns.successes}</TableHeaderCell>
                  <TableHeaderCell>{page.eligibleColumns.status}</TableHeaderCell>
                  <TableHeaderCell className="text-right">
                    {page.eligibleColumns.actions}
                  </TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {eligibleItems.map((item) => {
                  const status = eligibleStatus(item)
                  return (
                    <TableRow
                      key={`${item.listing_id}-${item.model}`}
                      interactive={false}
                    >
                      <TableCell>
                        <ModelName model={item.model} size="sm" />
                      </TableCell>
                      <TableCell>
                        <div className="text-meta font-medium text-ink">
                          {item.label?.trim() || page.channelUnnamed}
                        </div>
                        <div className="mt-0.5 text-caption text-ink-3">
                          {item.vendor || copy.common.none}
                        </div>
                      </TableCell>
                      <TableCell numeric className="tabular-nums text-meta text-ink-2">
                        {item.success_count}
                      </TableCell>
                      <TableCell>
                        <Tag tone={status.tone} dot>
                          {status.label}
                        </Tag>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => openForEligible(item)}
                        >
                          {item.reviewed ? page.actions.edit : page.actions.write}
                        </Button>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </Section>

      <Section title={page.sections.mine.title}>
        <p className="text-meta leading-5 text-ink-3">{page.sections.mine.lead}</p>
        <div className="mt-4">
          {mine.isPending ? (
            <TableSkeleton rows={4} columns={5} />
          ) : mine.isError ? (
            <ErrorBlock
              error={mine.error}
              message={reviewErrorMessage(mine.error)}
              onRetry={() => void mine.refetch()}
            />
          ) : mineItems.length === 0 ? (
            <Empty
              title={page.sections.mine.emptyTitle}
              reason={page.sections.mine.emptyReason}
              next={page.sections.mine.emptyNext}
            />
          ) : (
            <>
              <Table minWidth={960} size="compact">
                <TableHead>
                  <TableRow interactive={false}>
                    <TableHeaderCell>{page.mineColumns.model}</TableHeaderCell>
                    <TableHeaderCell>{page.mineColumns.listing}</TableHeaderCell>
                    <TableHeaderCell>{page.mineColumns.rating}</TableHeaderCell>
                    <TableHeaderCell>{page.mineColumns.content}</TableHeaderCell>
                    <TableHeaderCell>{page.mineColumns.images}</TableHeaderCell>
                    <TableHeaderCell>{page.mineColumns.status}</TableHeaderCell>
                    <TableHeaderCell>{page.mineColumns.updatedAt}</TableHeaderCell>
                    <TableHeaderCell className="text-right">
                      {page.mineColumns.actions}
                    </TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {mineItems.map((review) => (
                    <TableRow key={review.id} interactive={false}>
                      <TableCell>
                        <ModelName model={review.model} size="sm" />
                      </TableCell>
                      <TableCell className="tabular-nums text-meta text-ink-3">
                        #{review.listing_id}
                      </TableCell>
                      <TableCell>
                        <RatingStars value={review.rating} showValue />
                      </TableCell>
                      <TableCell>
                        {review.content.trim() ? (
                          <p className="max-w-[240px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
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
                        <Tag
                          tone={review.status === 'hidden' ? 'warning' : 'success'}
                          dot
                        >
                          {review.status === 'hidden'
                            ? page.status.hidden
                            : page.status.visible}
                        </Tag>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                        {formatDateTime(review.updated_at)}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => openForMine(review)}
                        >
                          {page.actions.edit}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {mineTotal > PAGE_SIZE ? (
                <Pagination
                  showSummary
                  page={minePage}
                  pageSize={PAGE_SIZE}
                  total={mineTotal}
                  onPageChange={setMinePage}
                  ariaLabel={page.paginationAria}
                  className="mt-4"
                />
              ) : null}
            </>
          )}
        </div>
      </Section>

      {target ? (
        <ReviewDrawer
          key={`${target.listingId}-${existing?.id ?? 'new'}`}
          target={target}
          existing={existing}
          onSubmitted={() => setMinePage(1)}
          onClose={closeDrawer}
        />
      ) : null}
    </div>
  )
}
