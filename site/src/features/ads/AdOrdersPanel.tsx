/**
 * 买家控制台 · 我的广告订单列表。
 *
 * 状态筛选与分页均由后端返回 PageInfo；待审核订单可修改素材或取消（确认后
 * 全额退款），active 订单展示起止时间与剩余天数，rejected/cancelled 展示
 * 拒绝原因与退款提示。素材按安全规则渲染（见 AdMaterialsView）。
 */

import type { ReactNode } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import {
  Button,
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

import {
  AD_ORDER_STATUSES,
  adKindLabel,
  adOrderStatusLabel,
  adOrderStatusTone,
  adSlotTitle,
  remainingAdDays,
  type AdOrder,
  type AdOrderStatus,
} from './ad-slots'
import { AdMaterialsView } from './AdMaterialsView'
import { adErrorMessage } from './errors'

const page = copy.pages.consoleAds

const filterOptions = [
  { value: 'all', label: page.filters.all },
  ...AD_ORDER_STATUSES.map((status) => ({
    value: status,
    label: page.status[status],
  })),
]

export interface AdOrdersPanelProps {
  orders: AdOrder[]
  total: number
  pageNo: number
  pageSize: number
  status: AdOrderStatus | 'all'
  pending: boolean
  error: unknown
  onRetry: () => void
  onStatusChange: (next: AdOrderStatus | 'all') => void
  onPageChange: (next: number) => void
  onEdit: (order: AdOrder) => void
  onCancel: (order: AdOrder) => void
}

function OrderPeriod(props: { order: AdOrder }) {
  const order = props.order
  if (order.status === 'pending_review') {
    return <span className="text-meta text-ink-3">{page.orderMeta.pendingHint}</span>
  }
  if (order.status === 'active') {
    const days = remainingAdDays(order.expires_at)
    return (
      <div className="space-y-0.5 text-meta leading-5 text-ink-3">
        <div>
          {page.orderMeta.period(
            formatDateTime(order.starts_at),
            formatDateTime(order.expires_at),
          )}
        </div>
        {days > 0 ? <div>{page.orderMeta.remaining(days)}</div> : null}
      </div>
    )
  }
  return <span className="text-ink-3">—</span>
}

export function AdOrdersPanel(props: AdOrdersPanelProps) {
  let body: ReactNode

  if (props.pending) {
    body = <TableSkeleton rows={4} columns={8} />
  } else if (props.error) {
    body = (
      <ErrorBlock
        error={props.error}
        message={adErrorMessage(props.error)}
        onRetry={props.onRetry}
      />
    )
  } else if (props.orders.length === 0) {
    body =
      props.status === 'all' ? (
        <Empty
          title={page.empty.orders.title}
          reason={page.empty.orders.reason}
          next={page.empty.orders.next}
        />
      ) : (
        <Empty
          title={page.empty.filtered.title}
          reason={page.empty.filtered.reason}
          next={page.empty.filtered.next}
        />
      )
  } else {
    body = (
      <>
        <Table minWidth={1320} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{page.columns.order}</TableHeaderCell>
              <TableHeaderCell>{page.columns.slot}</TableHeaderCell>
              <TableHeaderCell>{page.columns.kind}</TableHeaderCell>
              <TableHeaderCell numeric>{page.columns.days}</TableHeaderCell>
              <TableHeaderCell numeric>{page.columns.total}</TableHeaderCell>
              <TableHeaderCell>{page.columns.status}</TableHeaderCell>
              <TableHeaderCell>{page.columns.createdAt}</TableHeaderCell>
              <TableHeaderCell>{page.columns.period}</TableHeaderCell>
              <TableHeaderCell>{page.columns.materials}</TableHeaderCell>
              <TableHeaderCell className="text-right">
                {page.columns.actions}
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {props.orders.map((order) => (
              <TableRow key={order.id} interactive={false}>
                <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                  #{order.id}
                </TableCell>
                <TableCell className="whitespace-nowrap text-meta text-ink">
                  {adSlotTitle(order.slot_key)}
                </TableCell>
                <TableCell className="text-meta text-ink-2">
                  {adKindLabel(order.kind)}
                </TableCell>
                <TableCell numeric className="tabular-nums text-meta text-ink-2">
                  {order.days}
                </TableCell>
                <TableCell numeric className="whitespace-nowrap font-medium">
                  {formatYuan(order.total_micro)}
                </TableCell>
                <TableCell>
                  <Tag tone={adOrderStatusTone(order.status)} dot>
                    {adOrderStatusLabel(order.status)}
                  </Tag>
                  {order.status === 'rejected' && order.reject_reason.trim() ? (
                    <p className="mt-1 max-w-[220px] break-words text-caption leading-4 text-danger">
                      {page.orderMeta.rejectReason(order.reject_reason.trim())}
                    </p>
                  ) : null}
                  {order.status === 'rejected' || order.status === 'cancelled' ? (
                    <p className="mt-1 text-caption leading-4 text-ink-3">
                      {page.orderMeta.refunded}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                  {formatDateTime(order.created_at)}
                </TableCell>
                <TableCell>
                  <OrderPeriod order={order} />
                </TableCell>
                <TableCell>
                  <AdMaterialsView
                    kind={order.kind}
                    imageUrl={order.image_url}
                    targetUrl={order.target_url}
                    text={order.text}
                    labels={page.materials}
                    compact
                  />
                </TableCell>
                <TableCell className="text-right">
                  {order.status === 'pending_review' ? (
                    <div className="flex justify-end gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => props.onEdit(order)}
                      >
                        {page.actions.editMaterials}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => props.onCancel(order)}
                      >
                        {page.actions.cancel}
                      </Button>
                    </div>
                  ) : (
                    <span className="text-ink-3">—</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {props.total > props.pageSize ? (
          <Pagination
            showSummary
            page={props.pageNo}
            pageSize={props.pageSize}
            total={props.total}
            onPageChange={props.onPageChange}
            ariaLabel={page.paginationAria}
            className="mt-4"
          />
        ) : null}
      </>
    )
  }

  return (
    <Section title={page.sections.orders} hint={page.sections.ordersHint}>
      <div className="mb-4">
        <Segmented
          size="sm"
          options={filterOptions}
          value={props.status}
          ariaLabel={page.filters.aria}
          onChange={(next) => props.onStatusChange(next as AdOrderStatus | 'all')}
        />
      </div>
      {body}
    </Section>
  )
}
