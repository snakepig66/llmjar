import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'

import { formatDateTime } from '@/lib/time'
import {
  Button,
  CopyButton,
  Drawer,
  Empty,
  PageHeader,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@/ui'

import { ErrorBlock, OpsTabNav, TableSkeleton, TextInput, type OpsTabLink } from '@/features/admin/components'
import {
  PAYLOAD_LOGS_PAGE_SIZE,
  payloadLogDetailQuery,
  payloadLogsQuery,
  type PayloadLogSummary,
} from '@/features/admin/payload-logs-api'

export const Route = createFileRoute('/console/ops/payload-logs')({
  component: PayloadLogsPage,
})

const tabs: readonly OpsTabLink[] = [
  { to: '/console/ops/logs', label: '调用记录' },
  { to: '/console/ops/payload-logs', label: '明文日志' },
]

function todayLocal(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

function formatPayloadText(value: string | undefined): string {
  const text = value || ''
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return text
  }
}

function compactId(id: string): string {
  return id.length > 18 ? `…${id.slice(-14)}` : id
}

function PayloadDetailDrawer({ row, onClose }: { row: PayloadLogSummary | null; onClose: () => void }) {
  const detail = useQuery(payloadLogDetailQuery(row?.request_id ?? ''))
  if (!row) return null

  return (
    <Drawer
      open
      onOpenChange={(open) => !open && onClose()}
      title="明文日志"
      description={row.request_id}
      width="xl"
    >
      <div className="space-y-6">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-meta sm:grid-cols-3">
          <div>
            <dt className="text-caption text-ink-3">时间</dt>
            <dd className="mt-0.5 font-mono text-ink">{formatDateTime(row.timestamp)}</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-3">用户</dt>
            <dd className="mt-0.5 text-ink">{row.username || `#${row.user_id || 0}`}</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-3">模型</dt>
            <dd className="mt-0.5 font-mono text-ink break-all">{row.model || '—'}</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-3">令牌</dt>
            <dd className="mt-0.5 text-ink">{row.token_name || '—'}</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-3">渠道</dt>
            <dd className="mt-0.5 text-ink">{row.channel_name || `#${row.channel_id || 0}`}</dd>
          </div>
          <div>
            <dt className="text-caption text-ink-3">状态</dt>
            <dd className="mt-0.5"><Tag tone={row.status >= 400 ? 'danger' : 'success'}>{row.status}</Tag></dd>
          </div>
        </dl>

        {detail.isPending ? (
          <p className="text-meta text-ink-3">正在读取明文日志…</p>
        ) : detail.isError || !detail.data ? (
          <p className="text-meta text-ink-3">这条明文日志不存在或已被清理。</p>
        ) : (
          <div className="space-y-5">
            <section>
              <div className="mb-1.5 flex items-center justify-between">
                <h3 className="text-meta font-medium text-ink">
                  请求明文{detail.data.request_truncated ? '（已截断）' : ''}
                </h3>
                {detail.data.request_body ? <CopyButton text={detail.data.request_body} /> : null}
              </div>
              <pre className="max-h-[42vh] overflow-auto rounded-lg border border-line bg-surface/70 p-3 font-mono text-caption leading-relaxed text-ink whitespace-pre-wrap break-all">
                {formatPayloadText(detail.data.request_body) || '无内容'}
              </pre>
            </section>
            <section>
              <div className="mb-1.5 flex items-center justify-between">
                <h3 className="text-meta font-medium text-ink">
                  响应明文{detail.data.response_truncated ? '（已截断）' : ''}
                </h3>
                {detail.data.response_body ? <CopyButton text={detail.data.response_body} /> : null}
              </div>
              <pre className="max-h-[42vh] overflow-auto rounded-lg border border-line bg-surface/70 p-3 font-mono text-caption leading-relaxed text-ink whitespace-pre-wrap break-all">
                {formatPayloadText(detail.data.response_body) || '无内容'}
              </pre>
            </section>
          </div>
        )}
      </div>
    </Drawer>
  )
}

function PayloadLogsPage() {
  const [dateInput, setDateInput] = useState(todayLocal)
  const [usernameInput, setUsernameInput] = useState('')
  const [tokenInput, setTokenInput] = useState('')
  const [modelInput, setModelInput] = useState('')
  const [qInput, setQInput] = useState('')
  const [filters, setFilters] = useState({ date: todayLocal(), username: '', token_name: '', model_name: '', q: '' })
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<PayloadLogSummary | null>(null)

  const logs = useQuery(payloadLogsQuery({ ...filters, page, page_size: PAYLOAD_LOGS_PAGE_SIZE }))
  const rows = logs.data?.items ?? []
  const total = logs.data?.total ?? 0

  function submit() {
    setFilters({
      date: dateInput || todayLocal(),
      username: usernameInput.trim(),
      token_name: tokenInput.trim(),
      model_name: modelInput.trim(),
      q: qInput.trim(),
    })
    setPage(1)
  }

  return (
    <div className="space-y-4">
      <OpsTabNav tabs={tabs} ariaLabel="日志排查导航" />
      <PageHeader
        title="明文日志"
        lead="管理员专用的请求/响应明文诊断记录。按日期读取本地 JSONL 文件，全文搜索会匹配请求和响应内容。"
      />

      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-caption text-ink-3">日期</span>
          <TextInput type="date" value={dateInput} onChange={(event) => setDateInput(event.target.value)} className="h-10 w-40 px-3" />
        </label>
        <TextInput value={usernameInput} onChange={(event) => setUsernameInput(event.target.value)} placeholder="用户" className="h-10 w-32 px-3" />
        <TextInput value={tokenInput} onChange={(event) => setTokenInput(event.target.value)} placeholder="令牌" className="h-10 w-32 px-3" />
        <TextInput value={modelInput} onChange={(event) => setModelInput(event.target.value)} placeholder="模型" className="h-10 w-44 px-3" mono />
        <TextInput
          value={qInput}
          onChange={(event) => setQInput(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && submit()}
          placeholder="全文搜索请求/响应"
          className="h-10 min-w-56 flex-1 px-3"
          mono
        />
        <Button size="sm" onClick={submit} disabled={logs.isFetching}>查询</Button>
        <div className="ml-auto text-meta text-ink-3">共 <strong className="font-medium text-ink">{total}</strong> 条明文</div>
      </div>

      {logs.isPending ? (
        <TableSkeleton rows={10} columns={8} />
      ) : logs.isError ? (
        <ErrorBlock error={logs.error} onRetry={() => logs.refetch()} />
      ) : rows.length === 0 ? (
        <Empty title="这一天没有匹配的明文日志" reason="明文日志只记录开关开启后的 /v1 POST 中继请求。" />
      ) : (
        <>
          <Table minWidth={900} size="compact" className="[&_td]:px-3 [&_th]:px-3">
            <TableHead>
              <TableRow>
                <TableHeaderCell className="w-36">时间</TableHeaderCell>
                <TableHeaderCell>请求 ID</TableHeaderCell>
                <TableHeaderCell>用户</TableHeaderCell>
                <TableHeaderCell>令牌</TableHeaderCell>
                <TableHeaderCell>模型</TableHeaderCell>
                <TableHeaderCell>渠道</TableHeaderCell>
                <TableHeaderCell>状态</TableHeaderCell>
                <TableHeaderCell className="w-16">详情</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.request_id} interactive onClick={() => setSelected(row)}>
                  <TableCell className="font-mono text-meta whitespace-nowrap">{formatDateTime(row.timestamp).slice(5)}</TableCell>
                  <TableCell className="font-mono text-meta" title={row.request_id}>{compactId(row.request_id)}</TableCell>
                  <TableCell className="max-w-24 truncate text-meta" title={row.username}>{row.username || '—'}</TableCell>
                  <TableCell className="max-w-24 truncate text-meta" title={row.token_name}>{row.token_name || '—'}</TableCell>
                  <TableCell className="max-w-56 truncate font-mono text-meta" title={row.model}>{row.model || '—'}</TableCell>
                  <TableCell className="max-w-28 truncate text-meta" title={row.channel_name}>{row.channel_name || '—'}</TableCell>
                  <TableCell><Tag tone={row.status >= 400 ? 'danger' : 'success'}>{row.status}</Tag></TableCell>
                  <TableCell>
                    <span className="text-caption font-medium text-brand">查看</span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <Pagination
            compact
            page={page}
            pageSize={PAYLOAD_LOGS_PAGE_SIZE}
            total={total}
            onPageChange={setPage}
            showSummary
            ariaLabel="明文日志分页"
          />
        </>
      )}

      <PayloadDetailDrawer row={selected} onClose={() => setSelected(null)} />
    </div>
  )
}
