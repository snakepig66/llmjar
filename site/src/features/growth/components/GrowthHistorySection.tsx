/**
 * 成长与权益 · 成长记录。
 *
 * 数据来自 GET /api/user/growth/history?page=&page_size=；按充值时间倒序分页
 * 展示计入成长值的成功充值订单（充值单号、金额、成长值、时间）。加载/空态/
 * 错误重试完整；金额复用 formatCents（基于 lib/money）。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatCents } from '@/features/direct-ip/money'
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

import { growthHistoryQuery } from '../api'
import { growthErrorMessage } from '../errors'
import { GROWTH_HISTORY_PAGE_SIZE } from '../types'

const page = copy.pages.consoleGrowth
const records = page.records

export function GrowthHistorySection() {
  const [pageNo, setPageNo] = useState(1)
  const historyQuery = useQuery(growthHistoryQuery(pageNo, GROWTH_HISTORY_PAGE_SIZE))
  const items = historyQuery.data?.items ?? []
  const total = historyQuery.data?.total ?? 0

  let body
  if (historyQuery.isPending) {
    body = <TableSkeleton rows={5} columns={4} />
  } else if (historyQuery.isError) {
    body = (
      <ErrorBlock
        error={historyQuery.error}
        message={growthErrorMessage(historyQuery.error)}
        onRetry={() => void historyQuery.refetch()}
      />
    )
  } else if (items.length === 0) {
    body = (
      <Empty
        title={records.emptyTitle}
        reason={records.emptyReason}
        next={records.emptyNext}
      />
    )
  } else {
    body = (
      <>
        <p className="mb-3 text-meta tabular-nums text-ink-3">
          {records.count(total)}
        </p>
        <Table minWidth={760} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{records.columns.tradeNo}</TableHeaderCell>
              <TableHeaderCell>{records.columns.money}</TableHeaderCell>
              <TableHeaderCell>{records.columns.growth}</TableHeaderCell>
              <TableHeaderCell>{records.columns.createdAt}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id} interactive={false}>
                <TableCell>
                  {item.trade_no ? (
                    <span className="break-all font-mono text-meta text-ink-2">
                      {item.trade_no}
                    </span>
                  ) : (
                    <span className="text-meta text-ink-3">{copy.common.none}</span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink">
                  {formatCents(item.money_cents)}
                </TableCell>
                <TableCell className="whitespace-nowrap font-medium tabular-nums text-meta text-brand-ink">
                  {records.growthPlus(item.growth)}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                  {formatDateTime(item.created_at)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {total > GROWTH_HISTORY_PAGE_SIZE ? (
          <Pagination
            showSummary
            page={pageNo}
            pageSize={GROWTH_HISTORY_PAGE_SIZE}
            total={total}
            onPageChange={setPageNo}
            ariaLabel={records.paginationAria}
            className="mt-4"
          />
        ) : null}
      </>
    )
  }

  return (
    <Section title={records.title} hint={records.hint}>
      {body}
    </Section>
  )
}
