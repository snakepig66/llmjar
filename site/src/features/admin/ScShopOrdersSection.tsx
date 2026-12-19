/**
 * 运营后台 · SC 商店订单管理。
 *
 * GET /api/admin/sc-shop/orders?status=&page=&page_size= 返回带买家用户名的分页
 * 订单；按状态筛选/分页。待处理订单可打开完成发放或取消退款弹窗，其余只读。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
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
import {
  SC_ORDER_STATUSES,
  formatSC,
  scOrderProcessedAt,
  scOrderStatusLabel,
  scOrderStatusTone,
  type SCOrderAdminView,
  type SCOrderStatus,
} from '@/features/sc/sc'

import {
  ADMIN_SC_ORDERS_PAGE_SIZE,
  adminSCShopOrdersQuery,
} from './sc-shop-api'
import {
  ErrorBlock,
  FilterTabs,
  Section,
  TableSkeleton,
  type FilterTabOption,
} from './components'
import {
  ScOrderActionDialog,
  type ScOrderAction,
} from './ScOrderActionDialog'

const page = copy.pages.adminScShop
const ordersCopy = page.orders

type StatusFilter = 'all' | SCOrderStatus

const filterOptions: readonly FilterTabOption<StatusFilter>[] = [
  { value: 'all', label: ordersCopy.filters.all },
  ...SC_ORDER_STATUSES.map((status) => ({
    value: status,
    label: ordersCopy.filters[status],
  })),
]

export function ScShopOrdersSection() {
  const [status, setStatus] = useState<StatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)
  const [actionTarget, setActionTarget] = useState<{
    order: SCOrderAdminView
    action: ScOrderAction
  } | null>(null)
  const ordersQuery = useQuery(
    adminSCShopOrdersQuery(
      status === 'all' ? '' : status,
      pageNo,
      ADMIN_SC_ORDERS_PAGE_SIZE,
    ),
  )
  const items = ordersQuery.data?.items ?? []
  const total = ordersQuery.data?.total ?? 0

  function changeStatus(next: StatusFilter) {
    setStatus(next)
    setPageNo(1)
  }

  let body
  if (ordersQuery.isPending) {
    body = <TableSkeleton rows={4} columns={11} />
  } else if (ordersQuery.isError) {
    body = (
      <ErrorBlock
        error={ordersQuery.error}
        onRetry={() => void ordersQuery.refetch()}
      />
    )
  } else if (items.length === 0) {
    body =
      status === 'all' ? (
        <Empty
          title={ordersCopy.empty.title}
          reason={ordersCopy.empty.reason}
          next={ordersCopy.empty.next}
        />
      ) : (
        <Empty
          title={ordersCopy.empty.filteredTitle}
          reason={ordersCopy.empty.filteredReason}
          next={ordersCopy.empty.filteredNext}
        />
      )
  } else {
    body = (
      <>
        <p className="mb-3 text-meta tabular-nums text-ink-3">
          {ordersCopy.count(total)}
        </p>
        <Table minWidth={1360} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{ordersCopy.columns.order}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.user}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.item}</TableHeaderCell>
              <TableHeaderCell numeric>{ordersCopy.columns.quantity}</TableHeaderCell>
              <TableHeaderCell numeric>{ordersCopy.columns.unitPrice}</TableHeaderCell>
              <TableHeaderCell numeric>{ordersCopy.columns.total}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.status}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.note}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.createdAt}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.processedAt}</TableHeaderCell>
              <TableHeaderCell className="text-right">
                {ordersCopy.columns.actions}
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((order) => {
              const pending = order.status === 'pending'
              const processedAt = scOrderProcessedAt(order)
              return (
                <TableRow key={order.id} interactive={false}>
                  <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                    #{order.id}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="text-meta text-ink">
                      {order.username?.trim() || copy.pages.adminCommon.none}
                    </div>
                    <div className="text-caption tabular-nums text-ink-3">
                      #{order.user_id}
                    </div>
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
                      <p className="max-w-[220px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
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
                  <TableCell className="text-right">
                    {pending ? (
                      <div className="inline-flex items-center gap-2">
                        <Button
                          size="sm"
                          aria-label={page.orderAction.fulfill.title(order.id)}
                          onClick={() => setActionTarget({ order, action: 'fulfill' })}
                        >
                          {ordersCopy.fulfill}
                        </Button>
                        <Button
                          variant="danger"
                          size="sm"
                          aria-label={page.orderAction.cancel.title(order.id)}
                          onClick={() => setActionTarget({ order, action: 'cancel' })}
                        >
                          {ordersCopy.cancel}
                        </Button>
                      </div>
                    ) : (
                      <span className="text-meta text-ink-3">
                        {copy.pages.adminCommon.none}
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        {total > ADMIN_SC_ORDERS_PAGE_SIZE ? (
          <Pagination
            showSummary
            page={pageNo}
            pageSize={ADMIN_SC_ORDERS_PAGE_SIZE}
            total={total}
            onPageChange={setPageNo}
            ariaLabel={ordersCopy.paginationAria}
            className="mt-4"
          />
        ) : null}
      </>
    )
  }

  return (
    <Section title={page.sections.orders} hint={page.sections.ordersHint}>
      <div className="mb-5">
        <FilterTabs
          options={filterOptions}
          value={status}
          onChange={changeStatus}
          ariaLabel={ordersCopy.filters.aria}
        />
      </div>
      {body}

      {actionTarget ? (
        <ScOrderActionDialog
          key={`${actionTarget.action}-${actionTarget.order.id}`}
          order={actionTarget.order}
          action={actionTarget.action}
          onClose={() => setActionTarget(null)}
        />
      ) : null}
    </Section>
  )
}
