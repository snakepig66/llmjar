/**
 * 运营后台 · 广告租位订单审核列表。
 *
 * GET /api/admin/ad-slots/orders 支持 status 筛选与 page/page_size 分页，返回
 * PageInfo<AdOrder + username>。待审核订单可打开审核抽屉（查看素材、通过/拒绝），
 * 其余订单只读查看；素材按安全规则渲染（AdMaterialsView）。
 */

import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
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
  AD_ORDER_STATUSES,
  adOrderStatusTone,
  adSlotTitle,
  type AdOrderStatus,
} from '@/features/ads/ad-slots'
import { AdMaterialsView } from '@/features/ads/AdMaterialsView'

import {
  ADMIN_AD_ORDERS_PAGE_SIZE,
  adminAdSlotsOrdersQuery,
  type AdOrderAdminView,
} from './ad-slots-api'
import {
  ErrorBlock,
  FilterTabs,
  Section,
  TableSkeleton,
  type FilterTabOption,
} from './components'

const page = copy.pages.adminAdSlots
const ordersCopy = page.orders
const statusLabels = ordersCopy.status as Record<string, string>
const kindLabels = ordersCopy.kind as Record<string, string>

const filterOptions: readonly FilterTabOption<AdOrderStatus | 'all'>[] = [
  { value: 'all', label: ordersCopy.filters.all },
  ...AD_ORDER_STATUSES.map((status) => ({
    value: status,
    label: statusLabels[status] ?? status,
  })),
]

function kindLabel(kind: string): string {
  return kindLabels[kind] ?? kind
}

function statusLabel(status: string): string {
  return statusLabels[status] ?? status
}

export interface AdSlotsOrdersSectionProps {
  onReview: (order: AdOrderAdminView) => void
}

export function AdSlotsOrdersSection(props: AdSlotsOrdersSectionProps) {
  const [status, setStatus] = useState<AdOrderStatus | 'all'>('all')
  const [pageNo, setPageNo] = useState(1)
  const orders = useQuery(
    adminAdSlotsOrdersQuery(
      status === 'all' ? '' : status,
      pageNo,
      ADMIN_AD_ORDERS_PAGE_SIZE,
    ),
  )
  const items = orders.data?.items ?? []
  const total = orders.data?.total ?? 0

  function changeStatus(next: AdOrderStatus | 'all') {
    setStatus(next)
    setPageNo(1)
  }

  let body: ReactNode
  if (orders.isPending) {
    body = <TableSkeleton rows={5} columns={9} />
  } else if (orders.isError) {
    body = <ErrorBlock error={orders.error} onRetry={() => void orders.refetch()} />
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
          title={ordersCopy.emptyFiltered.title}
          reason={ordersCopy.emptyFiltered.reason}
          next={ordersCopy.emptyFiltered.next}
        />
      )
  } else {
    body = (
      <>
        <p className="mb-3 text-meta tabular-nums text-ink-3">
          {ordersCopy.count(total)}
        </p>
        <Table minWidth={1420} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{ordersCopy.columns.order}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.user}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.slot}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.kind}</TableHeaderCell>
              <TableHeaderCell numeric>{ordersCopy.columns.days}</TableHeaderCell>
              <TableHeaderCell numeric>{ordersCopy.columns.total}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.status}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.createdAt}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.period}</TableHeaderCell>
              <TableHeaderCell>{ordersCopy.columns.materials}</TableHeaderCell>
              <TableHeaderCell className="text-right">
                {ordersCopy.columns.actions}
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((order) => {
              const pending = order.status === 'pending_review'
              return (
                <TableRow key={order.id} interactive={false}>
                  <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                    #{order.id}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    <div className="text-meta text-ink">
                      {order.username?.trim() ||
                        copy.pages.adminCommon.none}
                    </div>
                    <div className="text-caption tabular-nums text-ink-3">
                      #{order.user_id}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-meta text-ink">
                    {adSlotTitle(order.slot_key)}
                  </TableCell>
                  <TableCell className="text-meta text-ink-2">
                    {kindLabel(order.kind)}
                  </TableCell>
                  <TableCell numeric className="tabular-nums text-meta text-ink-2">
                    {order.days}
                  </TableCell>
                  <TableCell numeric className="whitespace-nowrap font-medium">
                    {formatYuan(order.total_micro)}
                  </TableCell>
                  <TableCell>
                    <Tag tone={adOrderStatusTone(order.status)} dot>
                      {statusLabel(order.status)}
                    </Tag>
                    {order.status === 'rejected' && order.reject_reason.trim() ? (
                      <p className="mt-1 max-w-[220px] break-words text-caption leading-4 text-danger">
                        {order.reject_reason.trim()}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                    {formatDateTime(order.created_at)}
                  </TableCell>
                  <TableCell>
                    {order.status === 'active' && order.starts_at > 0 && order.expires_at > 0 ? (
                      <span className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                        {formatDateTime(order.starts_at)} – {formatDateTime(order.expires_at)}
                      </span>
                    ) : (
                      <span className="text-ink-3">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <AdMaterialsView
                      kind={order.kind}
                      imageUrl={order.image_url}
                      targetUrl={order.target_url}
                      text={order.text}
                      labels={page.drawer.materialsLabels}
                      compact
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant={pending ? 'primary' : 'secondary'}
                      size="sm"
                      onClick={() => props.onReview(order)}
                    >
                      {pending ? ordersCopy.review : ordersCopy.view}
                    </Button>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
        {total > ADMIN_AD_ORDERS_PAGE_SIZE ? (
          <Pagination
            showSummary
            page={pageNo}
            pageSize={ADMIN_AD_ORDERS_PAGE_SIZE}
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
    <Section title={page.sections.orders}>
      <div className="mb-5">
        <FilterTabs
          options={filterOptions}
          value={status}
          onChange={changeStatus}
          ariaLabel={ordersCopy.filters.aria}
        />
      </div>
      {body}
    </Section>
  )
}
