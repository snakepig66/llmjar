import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useMemo, useState } from 'react'

import { useAuth } from '@/lib/auth'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  PageHeader,
  Pagination,
  ModelName,
  Segmented,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/ui'

import { ADMIN_LOGS_PAGE_SIZE, adminLogsQuery } from '@/features/admin/logs-api'
import { ErrorBlock, OpsTabNav, TableSkeleton, TextInput, type OpsTabLink } from '@/features/admin/components'
import { AdminLogDetailDrawer } from '@/features/admin/log-detail-drawer'
import type { AdminLog } from '@/features/admin/logs-api'
import {
  ChannelPillBadge,
  IncomePillBadge,
  TableSortHeader,
  TimingMetricCell,
  TokensMetricCell,
} from '@/features/records/record-cells'
import { fetchQuotaPerUnit } from '@/features/admin/users-api'

export const Route = createFileRoute('/console/ops/logs')({
  component: LogsPage,
})

const tabs: readonly OpsTabLink[] = [
  { to: '/console/ops/logs', label: '调用记录' },
  { to: '/console/ops/payload-logs', label: '明文日志' },
]

type Scope = 'all' | 'self'
type Preset = 'today' | '7d' | '30d'

const PRESET_OPTIONS: { value: Preset; label: string }[] = [
  { value: 'today', label: '今天' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
]

function presetRange(preset: Preset, anchor: number): { start: number; end: number } {
  const end = Math.floor(anchor / 1000)
  const startOfDay = new Date(anchor)
  startOfDay.setHours(0, 0, 0, 0)
  if (preset === 'today') return { start: Math.floor(startOfDay.getTime() / 1000), end }
  const days = preset === '7d' ? 7 : 30
  return { start: Math.floor(startOfDay.getTime() / 1000) - (days - 1) * 86400, end }
}

function compactTime(timestamp: number): string {
  const full = formatDateTime(timestamp)
  return full.length >= 19 ? `${full.slice(5, 10)} ${full.slice(11, 19)}` : full
}

function compactText(value: string, max = 14): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}



function logStatus(row: AdminLog): { label: string; title: string; className: string } {
  if (row.stream_end_reason === 'client_gone' || row.stream_end_error === 'context canceled') {
    return {
      label: '取消',
      title: '客户端提前取消，不是上游报错；输入 tokens 可能已计费',
      className: 'border-amber-200/80 bg-amber-50 text-amber-700',
    }
  }
  if (row.stream_error_kind === 'context_length_exceeded') {
    return {
      label: '超限',
      title: '输入超过模型上下文限制，应压缩会话或缩短历史',
      className: 'border-orange-200/80 bg-orange-50 text-orange-700',
    }
  }
  if (row.stream_error_kind === 'reasoning_output_exhausted') {
    return {
      label: '空输出',
      title: 'max_tokens 被 reasoning 用完，模型没有返回正文',
      className: 'border-violet-200/80 bg-violet-50 text-violet-700',
    }
  }
  if (row.stream_end_reason === 'eof' || row.stream_end_reason === 'scanner_error') {
    return {
      label: '断流',
      title: '上游连接提前结束或响应不完整',
      className: 'border-rose-200/80 bg-rose-50 text-rose-700',
    }
  }
  if (row.stream_status === 'error' || row.marketplace_status === 'failed') {
    return {
      label: '失败',
      title: '请求失败，打开详情查看明文或上游响应',
      className: 'border-rose-200/80 bg-rose-50 text-rose-700',
    }
  }
  return {
    label: '消耗',
    title: '正常消耗',
    className: 'border-emerald-200/80 bg-emerald-50 text-emerald-700',
  }
}

function LogsPage() {
  const { user } = useAuth()
  const [scope, setScope] = useState<Scope>('all')
  const [preset, setPreset] = useState<Preset>('7d')
  const [usernameInput, setUsernameInput] = useState('')
  const [modelInput, setModelInput] = useState('')
  const [username, setUsername] = useState('')
  const [model, setModel] = useState('')
  const [page, setPage] = useState(1)
  const [anchor, setAnchor] = useState(() => Date.now())
  const [selectedLog, setSelectedLog] = useState<AdminLog | null>(null)

  const range = useMemo(() => presetRange(preset, anchor), [preset, anchor])
  const effectiveUsername = scope === 'self' ? user?.username ?? '' : username

  const perUnit = useQuery({
    queryKey: ['admin', 'quota-per-unit'],
    queryFn: fetchQuotaPerUnit,
    staleTime: 10 * 60_000,
  })
  const unit = perUnit.data ?? 1_000_000

  const logs = useQuery(
    adminLogsQuery({
      username: effectiveUsername,
      model_name: model,
      start_timestamp: range.start,
      end_timestamp: range.end,
      page,
      page_size: ADMIN_LOGS_PAGE_SIZE,
    }),
  )

  const rows = logs.data?.items ?? []
  const total = logs.data?.total ?? 0

  function submit() {
    setUsername(usernameInput.trim())
    setModel(modelInput.trim())
    setPage(1)
    setAnchor(Date.now())
  }

  function switchScope(next: Scope) {
    setScope(next)
    setPage(1)
  }

  function switchPreset(next: Preset) {
    setPreset(next)
    setPage(1)
    setAnchor(Date.now())
  }

  return (
    <div className="space-y-4">
      <OpsTabNav tabs={tabs} ariaLabel="日志排查导航" />
      <PageHeader
        title="调用记录"
        lead="全站所有用户的调用明细。默认显示全部用户，可切换为仅自己；时间范围为自然日。"
      />

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            options={[
              { value: 'all', label: '全部用户' },
              { value: 'self', label: '仅自己' },
            ]}
            value={scope}
            onChange={(value) => switchScope(value as Scope)}
            size="sm"
          />
          <Segmented
            options={PRESET_OPTIONS}
            value={preset}
            onChange={(value) => switchPreset(value as Preset)}
            size="sm"
          />
          <div className="ml-auto text-meta text-ink-3">
            共 <strong className="font-medium text-ink">{total}</strong> 条调用
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-56">
            <TextInput
              placeholder={scope === 'self' ? `仅看 ${user?.username ?? '自己'}` : '按用户名筛选'}
              value={scope === 'self' ? (user?.username ?? '') : usernameInput}
              disabled={scope === 'self'}
              onChange={(e) => setUsernameInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit()
              }}
            />
          </div>
          <div className="w-full sm:w-56">
            <TextInput
              placeholder="按模型筛选，如 deepseek-v4.1-flash-1017"
              value={modelInput}
              onChange={(e) => setModelInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit()
              }}
            />
          </div>
          <Button variant="secondary" size="sm" onClick={submit}>
            搜索
          </Button>
        </div>
      </div>

      {logs.isPending ? (
        <TableSkeleton rows={8} columns={9} />
      ) : logs.isError ? (
        <ErrorBlock error={logs.error} onRetry={() => void logs.refetch()} />
      ) : rows.length === 0 ? (
        <Empty
          title="暂无调用记录"
          reason={
            scope === 'self'
              ? '你在这个时间范围内没有调用记录'
              : '这个时间范围内没有匹配的调用记录'
          }
          next={scope === 'self' ? '切换到「全部用户」或调整时间范围' : '调整用户名、模型或时间范围后重试'}
        />
      ) : (
        <>
          <Table minWidth={980} className="[&_td]:px-2 [&_th]:px-2">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell className="w-[102px] min-w-[96px]">
                  <TableSortHeader title="请求 ID" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[178px] min-w-[165px]">
                  <TableSortHeader title="模型" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[96px] min-w-[88px]">
                  <TableSortHeader title="渠道" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[72px] min-w-[66px]">
                  <TableSortHeader title="用户" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[136px] min-w-[126px]">
                  <TableSortHeader title="TOKENS" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[96px] min-w-[88px]">
                  <TableSortHeader title="耗时" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[86px] min-w-[80px]">
                  <TableSortHeader title="费用" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[88px] min-w-[82px]">
                  <TableSortHeader title="收益" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[48px] min-w-[48px] text-center">
                  <TableSortHeader title="详情" />
                </TableHeaderCell>
                <TableHeaderCell className="w-[126px] min-w-[118px]">
                  <TableSortHeader title="时间" />
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => {
                const inProgress = row.marketplace_status === 'in_progress'
                const costMicro =
                  row.total_debit_micro || Math.round((row.quota / unit) * 1_000_000)
                const channelId = row.listing_id || row.channel
                const compactRequestId = row.request_id
                  ? row.request_id.length > 17
                    ? `…${row.request_id.slice(-10)}`
                    : row.request_id
                  : '—'
                return (
                  <TableRow
                    key={`${row.request_id || row.id}-${row.created_at}`}
                    interactive
                    className="h-[68px]"
                    onClick={() => setSelectedLog(row)}
                  >
                    <TableCell className="whitespace-nowrap">
                      <button
                        type="button"
                        className="rounded-full border border-line bg-surface px-2 py-0.5 font-mono text-caption text-ink-2 shadow-2xs"
                        title={row.request_id || undefined}
                        onClick={(event) => {
                          event.stopPropagation()
                          setSelectedLog(row)
                        }}
                      >
                        {compactRequestId}
                      </button>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <ModelName
                        model={row.model_name || '—'}
                        size="sm"
                        className="w-[150px] text-meta font-medium text-ink"
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <ChannelPillBadge
                        id={channelId}
                        subtext={compactText(row.channel_name || row.group || '—')}
                        cacheHit={row.cache_read_tokens > 0}
                        isInProgress={inProgress}
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-mono text-caption text-ink-2">#{row.user_id}</span>
                        <span className="max-w-[76px] truncate text-caption text-ink-3" title={row.username}>
                          {row.username || '—'}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <TokensMetricCell
                        input={row.prompt_tokens}
                        output={row.completion_tokens}
                        cacheRead={row.cache_read_tokens}
                        cacheWrite={row.cache_write_tokens}
                        isInProgress={inProgress}
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <TimingMetricCell
                        firstTokenMs={row.first_token_ms}
                        latencyMs={row.latency_ms}
                        outputTokens={row.completion_tokens}
                        isStream={row.is_stream}
                        isInProgress={inProgress}
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <span className="font-mono text-meta font-medium tabular-nums text-emerald-600 dark:text-emerald-400">
                        {formatYuan(costMicro)}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <IncomePillBadge
                        sellerCreditMicro={row.seller_credit_micro}
                        buyerPaidMicro={row.total_debit_micro}
                        platformFeeMicro={row.platform_fee_micro}
                      />
                    </TableCell>
                    <TableCell className="text-center whitespace-nowrap">
                      <div className="flex flex-col items-center gap-0.5">
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            setSelectedLog(row)
                          }}
                          className="inline-flex items-center justify-center rounded-md px-1.5 py-0.5 text-caption font-medium text-brand transition-colors hover:bg-brand/10"
                        >
                          查看
                        </button>
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation()
                            setSelectedLog(row)
                          }}
                          className="inline-flex items-center justify-center rounded-md px-1.5 py-0.5 text-caption font-medium text-emerald-600 transition-colors hover:bg-emerald-500/10"
                        >
                          明文
                        </button>
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="font-mono text-caption tabular-nums text-ink-2">
                          {compactTime(row.created_at)}
                        </span>
                        {(() => {
                          const status = logStatus(row)
                          return (
                            <span
                              title={status.title}
                              className={`inline-flex w-fit items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${status.className}`}
                            >
                              {status.label}
                            </span>
                          )
                        })()}
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>

          <div className="flex justify-end">
            <Pagination
              page={page}
              pageSize={ADMIN_LOGS_PAGE_SIZE}
              total={total}
              onPageChange={setPage}
              ariaLabel="调用记录分页"
              showSummary
            />
          </div>
        </>
      )}
      <AdminLogDetailDrawer log={selectedLog} onClose={() => setSelectedLog(null)} />
    </div>
  )
}
