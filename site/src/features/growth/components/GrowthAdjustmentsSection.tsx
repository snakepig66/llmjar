/**
 * 成长与权益 · 调整记录。
 *
 * 数据来自 GET /api/user/growth/adjustments?page=&page_size=；按调整时间倒序
 * 分页展示运营对本人成长值的手工调整（调整值、原因、时间）。成长值总量仍是
 * 充值成长值与调整值之和，本区块只解释两者的差额来源。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import {
  ErrorBlock,
  Section,
  TableSkeleton,
} from '@/features/console/components/DataState'
import { formatDateTime } from '@/lib/time'
import {
  Empty,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/ui'

import { growthAdjustmentsQuery } from '../api'
import { growthErrorMessage } from '../errors'
import { GROWTH_ADJUSTMENT_PAGE_SIZE } from '../types'

const page = copy.pages.consoleGrowth
const adjustments = page.adjustments

export function GrowthAdjustmentsSection() {
  const [pageNo, setPageNo] = useState(1)
  const query = useQuery(
    growthAdjustmentsQuery(pageNo, GROWTH_ADJUSTMENT_PAGE_SIZE),
  )
  const items = query.data?.items ?? []
  const total = query.data?.total ?? 0

  let body
  if (query.isPending) {
    body = <TableSkeleton rows={3} columns={3} />
  } else if (query.isError) {
    body = (
      <ErrorBlock
        error={query.error}
        message={growthErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    )
  } else if (items.length === 0) {
    body = (
      <Empty
        title={adjustments.emptyTitle}
        reason={adjustments.emptyReason}
        next={adjustments.emptyNext}
      />
    )
  } else {
    body = (
      <>
        <p className="mb-3 text-meta tabular-nums text-ink-3">
          {adjustments.count(total)}
        </p>
        <Table minWidth={640} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{adjustments.columns.delta}</TableHeaderCell>
              <TableHeaderCell>{adjustments.columns.reason}</TableHeaderCell>
              <TableHeaderCell>{adjustments.columns.createdAt}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id} interactive={false}>
                <TableCell
                  className={
                    item.delta < 0
                      ? 'whitespace-nowrap font-medium tabular-nums text-meta text-danger'
                      : 'whitespace-nowrap font-medium tabular-nums text-meta text-brand-ink'
                  }
                >
                  {item.delta < 0
                    ? adjustments.deltaMinus(item.delta)
                    : adjustments.deltaPlus(item.delta)}
                </TableCell>
                <TableCell>
                  {item.reason ? (
                    <span className="break-words text-meta text-ink-2">
                      {item.reason}
                    </span>
                  ) : (
                    <span className="text-meta text-ink-3">
                      {adjustments.noReason}
                    </span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                  {formatDateTime(item.created_at)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {total > GROWTH_ADJUSTMENT_PAGE_SIZE ? (
          <Pagination
            showSummary
            page={pageNo}
            pageSize={GROWTH_ADJUSTMENT_PAGE_SIZE}
            total={total}
            onPageChange={setPageNo}
            ariaLabel={adjustments.paginationAria}
            className="mt-4"
          />
        ) : null}
      </>
    )
  }

  return (
    <Section title={adjustments.title} hint={adjustments.hint}>
      {body}
    </Section>
  )
}
