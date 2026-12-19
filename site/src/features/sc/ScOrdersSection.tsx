/**
 * 买家控制台 · 我的 SC 订单。
 *
 * GET /api/user/sc-shop/orders?status=&page=&page_size=，支持状态筛选与分页；
 * 订单展示商品名称快照、数量、单价、总价、状态、备注与时间。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Empty,
  Pagination,
  Segmented,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@/ui'
import {
  ErrorBlock,
  Section,
  TableSkeleton,
} from '@/features/console/components/DataState'

import { scOrdersQuery } from './api'
import { scErrorMessage } from './errors'
import {
  SC_ORDERS_PAGE_SIZE,
  SC_ORDER_STATUSES,
  formatSC,
  scOrderProcessedAt,
  scOrderStatusLabel,
  scOrderStatusTone,
} from './sc'

const page = copy.pages.consoleScShop
const ordersCopy = page.orders

type StatusFilter = 'all' | (typeof SC_ORDER_STATUSES)[number]

const statusOptions = [
  { value: 'all', label: page.filters.all },
  ...SC_ORDER_STATUSES.map((status) => ({
    value: status,
    label: scOrderStatusLabel(status),
  })),
]

export function ScOrdersSection() {
  const [status, setStatus] = useState<StatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)
  const ordersQuery = useQuery(
    scOrdersQuery(status === 'all' ? '' : status, pageNo, SC_ORDERS_PAGE_SIZE),
  )
  const items = ordersQuery.data?.items ?? []
  const total = ordersQuery.data?.total ?? 0

  function changeStatus(next: string) {
    setStatus(next as StatusFilter)
    setPageNo(1)
  }

  let body
  if (ordersQuery.isPending) {
    body = <TableSkeleton rows={4} columns={9} />
  } else if (ordersQuery.isError) {
    body = (
      <ErrorBlock
        error={ordersQuery.error}
        message={scErrorMessage(ordersQuery.error)}
        onRetry={() => void ordersQuery.refetch()}
      />
    )
  } else if (items.length === 0) {
    body =
      status === 'all' ? (
        <Empty
          title={ordersCopy.emptyTitle}
          reason={ordersCopy.emptyReason}
          next={ordersCopy.emptyNext}
        />
      ) : (
        <Empty
          title={ordersCopy.filteredTitle}
          reason={ordersCopy.filteredReason}
          next={ordersCopy.filteredNext}
        />
      )
  } else {
    body = (
      <>
        <p className="mb-3 text-meta tabular-nums text-ink-3">
          {ordersCopy.count(total)}
        </p>
        <Table minWidth={1080} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{ordersCopy.columns.order}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.item}</TableHeaderCell>
              <TableHeaderCell numeric>{ordersCopy.columns.quantity}</TableHeaderCell>
              <TableHeaderCell numeric>{ordersCopy.columns.unitPrice}</TableHeaderCell>
              <TableHeaderCell numeric>{ordersCopy.columns.total}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.status}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.note}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.createdAt}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.processedAt}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((order) => {
              const processedAt = scOrderProcessedAt(order)
              return (
                <TableRow key={order.id} interactive={false}>
                  <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                    #{order.id}
                  </TableCell>
                  <TableCell className="min-w-[160px]">
                    <div className="break-words text-meta font-medium text-ink">
                      {order.item_name_snapshot}
                    </div>
                    <div className="mt-0.5 tabular-nums text-caption text-ink-3">
                      #{order.item_id}
                    </div>
                  </TableCell>
                  <TableCell numeric className="tabular-nums text-meta text-ink-2">
                    {order.quantity}
                  </TableCell>
                  <TableCell numeric className="whitespace-nowrap tabular-nums text-meta text-ink-2">
                    {formatSC(order.unit_price_sc)}
                  </TableCell>
                  <TableCell numeric className="whitespace-nowrap font-medium">
                    {formatSC(order.total_sc)}
                  </TableCell>
                  <TableCell>
                    <Tag tone={scOrderStatusTone(order.status)} dot>
                      {scOrderStatusLabel(order.status)}
                    </Tag>
                  </TableCell>
                  <TableCell>
                    {order.note.trim() ? (
                      <p className="max-w-[240px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                        {order.note}
                      </p>
                    ) : (
                      <span className="text-meta text-ink-3">
                        {ordersCopy.noNote}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                    {formatDateTime(order.created_at)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                    {processedAt > 0 ? formatDateTime(processedAt) : ordersCopy.noNote}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        {total > SC_ORDERS_PAGE_SIZE ? (
          <Pagination
            showSummary
            page={pageNo}
            pageSize={SC_ORDERS_PAGE_SIZE}
            total={total}
            onPageChange={setPageNo}
            ariaLabel={page.pagination.orders}
            className="mt-4"
          />
        ) : null}
      </>
    )
  }

  return (
    <Section
      title={page.sections.orders}
      hint={page.sections.ordersHint}
      action={
        <Segmented
          size="sm"
          options={statusOptions}
          value={status}
          onChange={changeStatus}
          ariaLabel={page.filters.aria}
        />
      }
    >
      {body}
    </Section>
  )
}
