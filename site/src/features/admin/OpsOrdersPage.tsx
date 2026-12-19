/**
 * 运营后台 · 支付订单（/console/ops/orders，root-only）。
 *
 * 后端接口（router/api-router.go / controller/topup.go）：
 *  - GET  /api/user/topup           全平台充值订单，分页 p/page_size，筛选 keyword（订单号）、status
 *  - POST /api/user/topup/complete  管理员补单 { trade_no }（仅 pending 可补，幂等）
 * 挂在 AdminAuth 组上；产品上本页只对超管开放，路由复用 requireRootRole，普通
 * 管理员仍可在「用户与充值 → 充值记录」查看同一份订单。
 *
 * 列表只按订单号搜索（后端 SearchAllTopUps 只匹配 trade_no）；金额取 payment 的
 * money 字段，按人民币元展示，到账额度取 amount 原值分组展示。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  PageHeader,
  Pagination,
  Segmented,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'

import { ConfirmDialog, ErrorBlock, PageSkeleton, TextInput } from './components'
import { adminErrorMessage } from './errors'
import { adminTopUpsQuery, completeAdminTopUp, type AdminTopUp } from './users-api'

const page = copy.pages.adminOrders
const PAGE_SIZE = 20
const integerFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })

type StatusFilter = 'all' | 'pending' | 'success' | 'failed' | 'expired'

const statusFilters: readonly { value: StatusFilter; label: string }[] = [
  { value: 'all', label: page.filters.all },
  { value: 'pending', label: page.filters.pending },
  { value: 'success', label: page.filters.success },
  { value: 'failed', label: page.filters.failed },
  { value: 'expired', label: page.filters.expired },
]

/** 支付金额（元浮点）→ 与 lib/money 同源的展示字符串，避免直接拼浮点。 */
function paymentAmount(money: number): string {
  if (!Number.isFinite(money)) return '—'
  return formatYuan(Math.round(money * 1_000_000))
}

function creditAmount(amount: number): string {
  if (!Number.isFinite(amount)) return '—'
  return integerFormat.format(amount)
}

function statusTone(status: string): 'brand' | 'warning' | 'danger' | 'neutral' {
  if (status === 'success') return 'brand'
  if (status === 'pending') return 'warning'
  if (status === 'failed') return 'danger'
  return 'neutral'
}

export function OpsOrdersPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<StatusFilter>('all')
  const [keyword, setKeyword] = useState('')
  const [search, setSearch] = useState('')
  const [pageNo, setPageNo] = useState(1)
  const [completeTarget, setCompleteTarget] = useState<AdminTopUp | null>(null)

  const topups = useQuery(
    adminTopUpsQuery(pageNo, PAGE_SIZE, search, status === 'all' ? '' : status),
  )

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ['admin', 'topups'] })
  }

  const complete = useMutation({
    mutationFn: (tradeNo: string) => completeAdminTopUp(tradeNo),
    onSuccess: async () => {
      toast.show({ title: page.toast.completed, tone: 'success' })
      setCompleteTarget(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'topups'] }),
        // 补单会给用户入账，余额与用户列表也应刷新。
        queryClient.invalidateQueries({ queryKey: ['admin', 'users'] }),
      ])
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function submitSearch() {
    setSearch(keyword.trim())
    setPageNo(1)
  }

  function changeStatus(next: StatusFilter) {
    setStatus(next)
    setPageNo(1)
  }

  function confirmComplete() {
    if (complete.isPending || !completeTarget) return
    complete.mutate(completeTarget.trade_no)
  }

  const rows = topups.data?.items ?? []
  const total = topups.data?.total ?? 0
  const filtered = search !== '' || status !== 'all'

  let body: ReactNode
  if (topups.isPending) {
    body = <PageSkeleton rows={8} />
  } else if (topups.isError) {
    body = <ErrorBlock error={topups.error} onRetry={refresh} />
  } else if (rows.length === 0) {
    if (filtered) {
      body = (
        <Empty
          title={page.empty.filteredTitle}
          reason={page.empty.filteredReason}
          next={page.empty.filteredNext}
        />
      )
    } else {
      body = (
        <Empty title={page.empty.title} reason={page.empty.reason} next={page.empty.next} />
      )
    }
  } else {
    body = (
      <>
        <Table minWidth={1180} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{page.columns.tradeNo}</TableHeaderCell>
              <TableHeaderCell>{page.columns.user}</TableHeaderCell>
              <TableHeaderCell numeric>{page.columns.amount}</TableHeaderCell>
              <TableHeaderCell numeric>{page.columns.credit}</TableHeaderCell>
              <TableHeaderCell>{page.columns.method}</TableHeaderCell>
              <TableHeaderCell>{page.columns.status}</TableHeaderCell>
              <TableHeaderCell>{page.columns.createdAt}</TableHeaderCell>
              <TableHeaderCell>{page.columns.completedAt}</TableHeaderCell>
              <TableHeaderCell className="text-right">
                {page.columns.actions}
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id} interactive={false}>
                <TableCell className="whitespace-nowrap font-mono text-caption text-ink-2">
                  {row.trade_no || '—'}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  #{row.user_id}
                </TableCell>
                <TableCell numeric className="whitespace-nowrap font-medium">
                  {paymentAmount(row.money)}
                </TableCell>
                <TableCell numeric className="whitespace-nowrap text-ink-2">
                  {creditAmount(row.amount)}
                </TableCell>
                <TableCell>
                  <div className="flex min-w-0 flex-col">
                    <span className="text-ink-2">{page.methodLabel(row.payment_method)}</span>
                    {row.payment_provider ? (
                      <span className="text-caption text-ink-3">
                        {page.providerLabel(row.payment_provider)}
                      </span>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell>
                  <Tag tone={statusTone(row.status)} dot>
                    {page.statusLabel(row.status)}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                  {row.create_time ? formatDateTime(row.create_time) : '—'}
                </TableCell>
                <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                  {row.complete_time ? formatDateTime(row.complete_time) : '—'}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end">
                    {row.status === 'pending' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={page.actions.completeLabel(row.trade_no)}
                        onClick={() => setCompleteTarget(row)}
                      >
                        {page.actions.complete}
                      </Button>
                    ) : (
                      <span className="text-ink-3">—</span>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {total > PAGE_SIZE ? (
          <Pagination
            compact
            showSummary
            page={pageNo}
            pageSize={PAGE_SIZE}
            total={total}
            onPageChange={setPageNo}
            ariaLabel={page.paginationAria}
          />
        ) : null}
      </>
    )
  }

  return (
    <>
      <PageHeader title={page.title} lead={page.lead} />

      <div className="mt-6 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-64">
              <TextInput
                aria-label={page.search.aria}
                placeholder={page.search.placeholder}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') submitSearch()
                }}
              />
            </div>
            <Button variant="secondary" size="sm" onClick={submitSearch}>
              {page.search.submit}
            </Button>
            <Segmented
              options={statusFilters.map((item) => ({ value: item.value, label: item.label }))}
              value={status}
              onChange={(value) => changeStatus(value as StatusFilter)}
              size="sm"
              ariaLabel={page.filters.aria}
            />
          </div>
          <div className="text-meta text-ink-3">{page.count(total)}</div>
        </div>

        {body}
      </div>

      <ConfirmDialog
        open={completeTarget !== null}
        title={completeTarget ? page.completeDialog.title(completeTarget.trade_no) : ''}
        description={
          completeTarget
            ? page.completeDialog.description(
                completeTarget.user_id,
                paymentAmount(completeTarget.money),
              )
            : ''
        }
        confirmLabel={page.completeDialog.confirm}
        tone="primary"
        loading={complete.isPending}
        onConfirm={confirmComplete}
        onClose={() => {
          if (!complete.isPending) setCompleteTarget(null)
        }}
      />
    </>
  )
}
