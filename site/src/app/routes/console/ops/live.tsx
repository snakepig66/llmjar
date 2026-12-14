/**
 * 运营后台 · 实时只读面板。
 *
 * 复用管理员调用日志接口轮询最近数据，不改转发链路、不写数据库。
 * 由于日志在请求结束后落库，页面展示的是近实时流量，不包含仍在进行中的请求。
 */

import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useEffect, useMemo, useRef } from 'react'

import { readTokenColor, useTheme } from '@/lib/theme'
import { formatDateTime } from '@/lib/time'
import {
  ModelName,
  PageHeader,
  Stat,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@/ui'

import { adminLogsQuery, type AdminLog } from '@/features/admin/logs-api'
import { ErrorBlock, PageSkeleton, RootOnly, Section } from '@/features/admin/components'

export const Route = createFileRoute('/console/ops/live')({
  component: LivePage,
})

type LogState = 'success' | 'cancelled' | 'error'

interface MinutePoint {
  label: string
  success: number
  cancelled: number
  error: number
}

interface ChannelSummary {
  key: string
  name: string
  total: number
  success: number
  cancelled: number
  error: number
  tokens: number
  avgLatencyMs: number
  lastAt: number
}

const countFormat = new Intl.NumberFormat('zh-CN')
const compactFormat = new Intl.NumberFormat('zh-CN', {
  notation: 'compact',
  maximumFractionDigits: 1,
})

function formatCount(value: number): string {
  return countFormat.format(value)
}

function formatCompact(value: number): string {
  return compactFormat.format(value)
}

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`
  return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s`
}

function logState(row: AdminLog): LogState {
  if (row.stream_end_reason === 'client_gone' || row.stream_end_error === 'context canceled') {
    return 'cancelled'
  }
  if (
    row.stream_status === 'error' ||
    row.marketplace_status === 'failed' ||
    row.stream_end_reason === 'eof' ||
    row.stream_end_reason === 'scanner_error'
  ) {
    return 'error'
  }
  return 'success'
}

function stateTag(state: LogState) {
  if (state === 'cancelled') return <Tag tone="warning" dot>取消</Tag>
  if (state === 'error') return <Tag tone="danger" dot>异常</Tag>
  return <Tag tone="success" dot>成功</Tag>
}

function stateTitle(row: AdminLog): string {
  const state = logState(row)
  if (state === 'cancelled') return '客户端提前取消；常见于长时间无输出或用户主动停止'
  if (state === 'error') return row.stream_end_error || row.stream_end_reason || row.marketplace_status || '请求异常'
  return '正常完成'
}

function percentile(values: number[], ratio: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)
  return sorted[Math.max(0, index)]
}

function minuteLabel(timestamp: number): string {
  const date = new Date(timestamp * 1000)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function buildMinuteSeries(rows: AdminLog[], nowMs: number): MinutePoint[] {
  const minuteMs = 60_000
  const endMinute = Math.floor(nowMs / minuteMs)
  const buckets: MinutePoint[] = Array.from({ length: 30 }, (_, index) => {
    const minute = endMinute - (29 - index)
    return {
      label: minuteLabel(minute * 60),
      success: 0,
      cancelled: 0,
      error: 0,
    }
  })
  const startMinute = endMinute - 29
  for (const row of rows) {
    const minute = Math.floor((row.created_at * 1000) / minuteMs)
    const index = minute - startMinute
    if (index < 0 || index >= buckets.length) continue
    buckets[index][logState(row)] += 1
  }
  return buckets
}

function summarizeChannels(rows: AdminLog[]): ChannelSummary[] {
  const groups = new Map<string, AdminLog[]>()
  for (const row of rows) {
    const key = `${row.channel || 0}:${row.channel_name || '未知渠道'}`
    const list = groups.get(key) ?? []
    list.push(row)
    groups.set(key, list)
  }
  return Array.from(groups.entries())
    .map(([key, list]) => {
      const latencies = list.map((row) => row.latency_ms).filter((value) => value > 0)
      return {
        key,
        name: key.split(':').slice(1).join(':') || '未知渠道',
        total: list.length,
        success: list.filter((row) => logState(row) === 'success').length,
        cancelled: list.filter((row) => logState(row) === 'cancelled').length,
        error: list.filter((row) => logState(row) === 'error').length,
        tokens: list.reduce((sum, row) => sum + row.prompt_tokens + row.completion_tokens, 0),
        avgLatencyMs: latencies.length
          ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
          : 0,
        lastAt: Math.max(...list.map((row) => row.created_at)),
      }
    })
    .sort((a, b) => b.total - a.total)
}

function LiveTrafficChart({ points }: { points: MinutePoint[] }) {
  const container = useRef<HTMLDivElement | null>(null)
  const { dark } = useTheme()

  useEffect(() => {
    let disposed = false
    let chart: import('echarts/core').EChartsType | null = null
    let observer: ResizeObserver | null = null

    const surface = readTokenColor('--color-surface', '#ffffff')
    const line = readTokenColor('--color-line', '#eceef2')
    const ink2 = readTokenColor('--color-ink-2', '#4b5160')
    const ink3 = readTokenColor('--color-ink-3', '#8a909c')

    void (async () => {
      const [core, charts, components, renderers] = await Promise.all([
        import('echarts/core'),
        import('echarts/charts'),
        import('echarts/components'),
        import('echarts/renderers'),
      ])
      core.use([
        charts.BarChart,
        components.GridComponent,
        components.TooltipComponent,
        components.LegendComponent,
        renderers.CanvasRenderer,
      ])
      if (disposed || !container.current) return

      chart = core.init(container.current, undefined, { renderer: 'canvas' })
      chart.setOption({
        animationDuration: 180,
        grid: { left: 4, right: 8, top: 12, bottom: 30, containLabel: true },
        legend: {
          bottom: 0,
          icon: 'roundRect',
          itemWidth: 10,
          itemHeight: 10,
          textStyle: { color: ink3, fontSize: 12 },
        },
        tooltip: {
          trigger: 'axis',
          backgroundColor: surface,
          borderColor: line,
          borderWidth: 1,
          padding: [8, 10],
          extraCssText: 'border-radius:10px;box-shadow:none;',
          textStyle: { color: ink2, fontSize: 12 },
          axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(77,107,254,0.06)' } },
        },
        xAxis: {
          type: 'category',
          data: points.map((point) => point.label),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: line } },
          axisLabel: { color: ink3, fontSize: 11, interval: 5 },
        },
        yAxis: {
          type: 'value',
          minInterval: 1,
          splitLine: { lineStyle: { color: line } },
          axisLabel: { color: ink3, fontSize: 11 },
        },
        series: [
          {
            name: '成功',
            type: 'bar',
            stack: 'requests',
            data: points.map((point) => point.success),
            barMaxWidth: 14,
            itemStyle: { color: '#34c3a2' },
          },
          {
            name: '取消',
            type: 'bar',
            stack: 'requests',
            data: points.map((point) => point.cancelled),
            barMaxWidth: 14,
            itemStyle: { color: '#f2a93b' },
          },
          {
            name: '异常',
            type: 'bar',
            stack: 'requests',
            data: points.map((point) => point.error),
            barMaxWidth: 14,
            itemStyle: { color: '#f27272', borderRadius: [3, 3, 0, 0] },
          },
        ],
      })

      observer = new ResizeObserver(() => chart?.resize())
      observer.observe(container.current)
    })()

    return () => {
      disposed = true
      observer?.disconnect()
      chart?.dispose()
    }
  }, [points, dark])

  return <div ref={container} className="h-[240px] w-full" role="img" aria-label="近 30 分钟请求量图" />
}

function LivePage() {
  return (
    <RootOnly>
      <LiveContent />
    </RootOnly>
  )
}

function LiveContent() {
  const windowStart = useMemo(() => Math.floor(Date.now() / 1000) - 3600, [])
  const logs = useQuery({
    ...adminLogsQuery({
      start_timestamp: windowStart,
      page: 1,
      page_size: 100,
    }),
    refetchInterval: 5000,
    refetchIntervalInBackground: true,
  })

  const rows = useMemo(() => logs.data?.items ?? [], [logs.data])
  const points = useMemo(
    () => buildMinuteSeries(rows, logs.dataUpdatedAt || Date.now()),
    [rows, logs.dataUpdatedAt],
  )
  const channels = useMemo(() => summarizeChannels(rows), [rows])

  const summary = useMemo(() => {
    const states = rows.map(logState)
    const total = rows.length
    const success = states.filter((state) => state === 'success').length
    const cancelled = states.filter((state) => state === 'cancelled').length
    const error = states.filter((state) => state === 'error').length
    const latencies = rows.map((row) => row.latency_ms).filter((value) => value > 0)
    const firstTokens = rows.map((row) => row.first_token_ms).filter((value) => value > 0)
    const promptTokens = rows.reduce((sum, row) => sum + row.prompt_tokens, 0)
    const completionTokens = rows.reduce((sum, row) => sum + row.completion_tokens, 0)
    return {
      total,
      success,
      cancelled,
      error,
      successRate: total ? (success / total) * 100 : 100,
      avgLatencyMs: latencies.length
        ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length
        : 0,
      p95LatencyMs: percentile(latencies, 0.95),
      avgFirstTokenMs: firstTokens.length
        ? firstTokens.reduce((sum, value) => sum + value, 0) / firstTokens.length
        : 0,
      promptTokens,
      completionTokens,
    }
  }, [rows])

  const exceptions = rows.filter((row) => logState(row) !== 'success').slice(0, 8)
  const recent = rows.slice(0, 12)
  const latest = rows[0]

  if (logs.isPending) return <PageSkeleton rows={7} />
  if (logs.isError) {
    return (
      <div className="space-y-4">
        <PageHeader title="实时面板" lead="中转站近实时流量、渠道与异常。" />
        <ErrorBlock error={logs.error} onRetry={() => void logs.refetch()} />
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="实时面板"
        lead="每 5 秒自动刷新，展示最近一小时已落库请求；不包含仍在进行中的请求。"
      />

      <div className="flex flex-wrap items-center gap-2 text-meta text-ink-3">
        <Tag tone="brand" dot>只读</Tag>
        <span>最近更新：{logs.dataUpdatedAt ? formatDateTime(Math.floor(logs.dataUpdatedAt / 1000)) : '—'}</span>
        {latest ? <span>最新请求：{formatDateTime(latest.created_at)}</span> : null}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <section className="glass p-5">
          <Stat label="最近一小时请求" value={formatCount(summary.total)} hint={`成功 ${summary.success} · 取消 ${summary.cancelled} · 异常 ${summary.error}`} />
        </section>
        <section className="glass p-5">
          <Stat label="成功率" value={`${summary.successRate.toFixed(1)}%`} hint="取消不计入成功" tone={summary.error ? 'danger' : summary.cancelled ? 'warning' : 'success'} />
        </section>
        <section className="glass p-5">
          <Stat label="平均 / P95 耗时" value={`${formatMs(summary.avgLatencyMs)} / ${formatMs(summary.p95LatencyMs)}`} hint={`平均首 token ${formatMs(summary.avgFirstTokenMs)}`} />
        </section>
        <section className="glass p-5">
          <Stat label="Tokens" value={formatCompact(summary.promptTokens + summary.completionTokens)} hint={`输入 ${formatCompact(summary.promptTokens)} · 输出 ${formatCompact(summary.completionTokens)}`} />
        </section>
      </div>

      <Section title="近 30 分钟请求量" hint="按分钟聚合">
        <LiveTrafficChart points={points} />
      </Section>

      <div className="grid gap-5 xl:grid-cols-[1fr_1.15fr]">
        <Section title="渠道实时分布" hint={`${channels.length} 个渠道`}>
          <Table minWidth={620} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>渠道</TableHeaderCell>
                <TableHeaderCell numeric>请求</TableHeaderCell>
                <TableHeaderCell numeric>取消/异常</TableHeaderCell>
                <TableHeaderCell numeric>平均耗时</TableHeaderCell>
                <TableHeaderCell numeric>Tokens</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {channels.slice(0, 8).map((channel) => (
                <TableRow key={channel.key} interactive={false}>
                  <TableCell>
                    <span className="font-medium text-ink">{channel.name}</span>
                    <span className="ml-2 font-mono text-caption text-ink-3">#{channel.key.split(':')[0]}</span>
                    <div className="mt-1 text-caption text-ink-3">最近 {formatDateTime(channel.lastAt)}</div>
                  </TableCell>
                  <TableCell numeric className="tabular-nums">{formatCount(channel.total)}</TableCell>
                  <TableCell numeric className="tabular-nums">
                    <span className={channel.cancelled + channel.error ? 'text-danger' : 'text-ink-3'}>
                      {channel.cancelled}/{channel.error}
                    </span>
                  </TableCell>
                  <TableCell numeric className="tabular-nums">{formatMs(channel.avgLatencyMs)}</TableCell>
                  <TableCell numeric className="tabular-nums">{formatCompact(channel.tokens)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>

        <Section title="最近异常" hint={exceptions.length ? `${exceptions.length} 条` : '当前无异常'}>
          {exceptions.length === 0 ? (
            <div className="rounded-md border border-emerald-200/70 bg-emerald-50 px-4 py-5 text-meta text-emerald-700">
              最近一小时样本里没有取消或失败请求。
            </div>
          ) : (
            <Table minWidth={640} size="compact">
              <TableHead>
                <TableRow interactive={false}>
                  <TableHeaderCell>状态</TableHeaderCell>
                  <TableHeaderCell>时间</TableHeaderCell>
                  <TableHeaderCell>模型</TableHeaderCell>
                  <TableHeaderCell>渠道</TableHeaderCell>
                  <TableHeaderCell>说明</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {exceptions.map((row) => (
                  <TableRow key={row.id} interactive={false}>
                    <TableCell>{stateTag(logState(row))}</TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{formatDateTime(row.created_at)}</TableCell>
                    <TableCell><ModelName model={row.model_name} /></TableCell>
                    <TableCell>{row.channel_name || `#${row.channel}`}</TableCell>
                    <TableCell className="max-w-[260px] truncate" title={stateTitle(row)}>{stateTitle(row)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>
      </div>

      <Section title="最新请求" hint={`最多显示 ${recent.length} 条`}>
        <Table minWidth={900} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>状态</TableHeaderCell>
              <TableHeaderCell>时间</TableHeaderCell>
              <TableHeaderCell>用户</TableHeaderCell>
              <TableHeaderCell>模型</TableHeaderCell>
              <TableHeaderCell>渠道</TableHeaderCell>
              <TableHeaderCell numeric>耗时</TableHeaderCell>
              <TableHeaderCell numeric>首 token</TableHeaderCell>
              <TableHeaderCell numeric>输入/输出</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {recent.map((row) => (
              <TableRow key={row.id} interactive={false}>
                <TableCell><span title={stateTitle(row)}>{stateTag(logState(row))}</span></TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{formatDateTime(row.created_at)}</TableCell>
                <TableCell>{row.username || '—'}</TableCell>
                <TableCell><ModelName model={row.model_name} /></TableCell>
                <TableCell>{row.channel_name || `#${row.channel}`}</TableCell>
                <TableCell numeric className="tabular-nums">{formatMs(row.latency_ms)}</TableCell>
                <TableCell numeric className="tabular-nums">{formatMs(row.first_token_ms)}</TableCell>
                <TableCell numeric className="tabular-nums">{formatCompact(row.prompt_tokens)}/{formatCompact(row.completion_tokens)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>
    </div>
  )
}
