/**
 * 运营后台 · 内置网关。
 *
 * Devin 网关状态页：日/周额度、免费模型切换、服务状态与最近请求。
 * 数据来自 /api/devin-gateway/*，后端代理到本机回环面板，上游凭据不出服务器。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import { cn } from '@/lib/cn'
import { formatDate, formatDateTime, formatTime } from '@/lib/time'
import {
  Button,
  Empty,
  PageHeader,
  Select,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'

import { ErrorBlock, PageSkeleton, Section } from '@/features/admin/components'
import { adminErrorMessage } from '@/features/admin/errors'

export const Route = createFileRoute('/console/ops/gateway')({
  component: GatewayContent,
})

const page = copy.pages.adminGateway

interface GatewayQuota {
  daily?: number | null
  weekly?: number | null
  overage?: number | null
  reset?: number | null
  plan?: string | null
  error?: string | null
}

interface GatewayChannel {
  status?: number
  base_url?: string
  upstream?: string
}

interface GatewayRequest {
  t: number
  model: string
  sec: number
  stream: boolean
  quota: number
  pt: number
  ct: number
}

interface GatewayProbe {
  ok: boolean
  code: number
  ms: number
  error?: string
}

interface GatewayRow {
  id: number
  name: string
  type: number
  base_url: string
  models: string
  status: number
  probe: GatewayProbe
}

interface ServiceRow {
  name: string
  ok: boolean
  detail: string
}

interface GatewayStatus {
  quota?: GatewayQuota
  channel?: GatewayChannel
  requests?: GatewayRequest[]
  free?: string[]
  gateways?: GatewayRow[]
  services?: ServiceRow[]
}

function gatewayStatusQuery() {
  return {
    queryKey: ['devin-gateway', 'status'] as const,
    queryFn: () => api.get<GatewayStatus>('/devin-gateway/status'),
    refetchInterval: 5000,
  }
}

function presentNumber(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function formatSignedDollar(micros: number): string {
  const amount = Math.abs(micros / 1_000_000).toFixed(2)
  return micros < 0 ? `-$${amount}` : `$${amount}`
}

function quotaTone(percent: number | undefined): string {
  if (percent === undefined) return 'bg-ink-3'
  if (percent <= 10) return 'bg-danger'
  if (percent <= 30) return 'bg-warn'
  return 'bg-brand'
}

function QuotaBar({ percent }: { percent?: number }) {
  const width = Math.max(0, Math.min(100, percent ?? 0))
  return (
    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-bg-subtle">
      <div
        className={cn('h-full rounded-full transition-[width] duration-300', quotaTone(percent))}
        style={{ width: `${width}%` }}
      />
    </div>
  )
}

export function GatewayContent() {
  const queryClient = useQueryClient()
  const toast = useToast()
  const status = useQuery(gatewayStatusQuery())
  const [selected, setSelected] = useState<string | null>(null)

  const upstream = status.data?.channel?.upstream ?? ''
  useEffect(() => {
    if (selected !== null && selected === upstream) setSelected(null)
  }, [selected, upstream])

  const switchModel = useMutation({
    mutationFn: (model: string) => api.post('/devin-gateway/switch', { upstream: model }),
    onSuccess: () => {
      toast.show({ title: page.model.success, tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: ['devin-gateway'] })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  if (status.isPending) {
    return (
      <>
        <PageHeader title={page.title} lead={page.lead} />
        <div className="mt-6">
          <PageSkeleton rows={6} />
        </div>
      </>
    )
  }

  if (status.isError) {
    return (
      <>
        <PageHeader title={page.title} lead={page.lead} />
        <div className="mt-6">
          <ErrorBlock error={status.error} onRetry={() => void status.refetch()} />
        </div>
      </>
    )
  }

  const data = status.data
  const quota: GatewayQuota = data.quota ?? {}
  const freeModels = data.free ?? []
  const gateways = data.gateways ?? []
  const services = data.services ?? []
  const requests = data.requests ?? []
  const modelChoices = upstream && !freeModels.includes(upstream) ? [upstream, ...freeModels] : freeModels
  const options = modelChoices.map((model) => ({ value: model, label: model }))
  const selectedModel = selected ?? upstream
  const modelDirty = Boolean(selectedModel) && selectedModel !== upstream

  const onlineServices = services.filter((service) => service.ok).length
  const enabledGateways = gateways.filter((gateway) => gateway.status === 1).length
  let servicesTone: 'neutral' | 'success' | 'warning' = 'neutral'
  if (services.length > 0) {
    servicesTone = onlineServices === services.length ? 'success' : 'warning'
  }
  const serviceSummary = services.length
    ? page.health.summary(onlineServices, services.length)
    : page.health.empty
  const gatewaySummary = page.gateways.summary(enabledGateways, gateways.length)

  const overage = presentNumber(quota.overage)
  const reset = presentNumber(quota.reset)

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <Button variant="secondary" size="sm" onClick={() => void status.refetch()}>
            {page.refresh}
          </Button>
        }
      />

      <section aria-labelledby="gateway-overview-title" className="mt-6 card @container p-5 sm:p-6">
        <div className="flex flex-col gap-3 border-b border-line pb-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 id="gateway-overview-title" className="text-title font-semibold tracking-tight text-ink">
              {page.overview.title}
            </h2>
            <p className="mt-1 text-meta leading-5 text-ink-3">
              {page.overview.currentUpstream}
              <span className="ml-1 font-mono text-ink">{upstream || copy.common.none}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Tag tone={servicesTone} dot={services.length > 0}>
              {serviceSummary}
            </Tag>
            <Tag tone="neutral">{gatewaySummary}</Tag>
          </div>
        </div>

        <div className="grid gap-5 pt-5 @3xl:grid-cols-[minmax(0,0.95fr)_minmax(0,0.85fr)_minmax(0,1.2fr)]">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-body font-medium text-ink">{page.model.title}</h3>
              {modelDirty ? <Tag tone="brand">{page.model.pending}</Tag> : null}
            </div>
            <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
              <Select
                wrapperClassName="min-w-0 flex-1"
                label={page.model.label}
                className="h-10"
                options={options}
                value={selectedModel}
                onChange={(event) => setSelected(event.target.value)}
              />
              <Button
                className="shrink-0"
                disabled={!modelDirty || switchModel.isPending}
                onClick={() => switchModel.mutate(selectedModel)}
              >
                {switchModel.isPending ? page.model.applying : page.model.apply}
              </Button>
            </div>
            <p className="mt-2 text-meta leading-5 text-ink-3">{page.model.hint}</p>
          </div>

          <div className="min-w-0 border-t border-line pt-5 @3xl:border-l @3xl:border-t-0 @3xl:pl-5 @3xl:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-body font-medium text-ink">{page.quota.title}</h3>
              {quota.plan ? <Tag tone="brand">{`${page.quota.plan}：${quota.plan}`}</Tag> : null}
            </div>
            <div className="mt-4 space-y-3">
              <QuotaMeter
                label={page.quota.daily}
                percent={quota.daily}
                hint={quota.error ? page.quota.error : undefined}
                missingHint={page.quota.missing}
              />
              <QuotaMeter label={page.quota.weekly} percent={quota.weekly} missingHint={page.quota.missing} />
            </div>
            <dl className="mt-3 space-y-2 border-t border-line pt-3">
              <div className="flex items-baseline justify-between gap-3">
                <dt className="text-meta leading-5 text-ink-3">{page.quota.overage}</dt>
                <dd
                  className={cn(
                    'text-body font-semibold tabular-nums',
                    overage !== undefined && overage < 0 ? 'text-danger' : 'text-ink',
                  )}
                >
                  {overage !== undefined ? formatSignedDollar(overage) : copy.common.none}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <dt className="whitespace-nowrap text-meta leading-5 text-ink-3">{page.quota.reset}</dt>
                <dd className="whitespace-nowrap text-body font-semibold tabular-nums text-ink" title={reset !== undefined ? formatDateTime(reset) : undefined}>
                  {reset !== undefined ? `${formatDate(reset)} ${formatTime(reset)}` : copy.common.none}
                </dd>
              </div>
            </dl>
          </div>

          <div className="min-w-0 border-t border-line pt-4 @3xl:border-l @3xl:border-t-0 @3xl:pl-5 @3xl:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-body font-medium text-ink">{page.health.title}</h3>
            </div>
            {services.length ? (
              <ul className="mt-3 space-y-2">
                {services.map((service) => (
                  <li key={service.name} className="flex h-9 min-w-0 items-center gap-2 rounded-md border border-line bg-surface/70 px-2.5">
                    <StatusDot level={service.ok ? 'available' : 'offline'} />
                    <span className="min-w-0 flex-1 truncate text-meta font-medium text-ink" title={service.name}>
                      {service.name}
                    </span>
                    <span className="max-w-[42%] truncate text-caption text-ink-3" title={service.detail}>
                      {service.detail}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-meta leading-5 text-ink-3">{page.health.empty}</p>
            )}
          </div>
        </div>
      </section>

      <Section className="mt-6 @container" title={page.gateways.title} hint={gatewaySummary}>
        <ul className="grid list-none grid-cols-1 gap-3 @md:grid-cols-2 @3xl:grid-cols-3">
          {gateways.map((gateway) => (
            <li key={gateway.id} className="min-w-0">
              <Link
                to="/console/ops/channels"
                search={{ filter: String(gateway.id) }}
                className="group flex aspect-square min-w-0 flex-col rounded-lg border border-line bg-surface/75 p-4 shadow-sm transition-[border-color,box-shadow,transform] hover:border-brand/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand/20"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-body font-semibold text-ink" title={gateway.name || `#${gateway.id}`}>
                      {gateway.name || `#${gateway.id}`}
                    </h3>
                    <p className="mt-0.5 font-mono text-caption text-ink-3">#{gateway.id}</p>
                  </div>
                  <ChannelStateTag status={gateway.status} />
                </div>

                <dl className="mt-4 min-w-0 space-y-3">
                  <div className="min-w-0">
                    <dt className="text-caption text-ink-3">{page.gateways.columns.url}</dt>
                    <dd className="mt-0.5 truncate font-mono text-meta text-ink-2" title={gateway.base_url}>
                      {gateway.base_url || copy.common.none}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-caption text-ink-3">{page.gateways.columns.models}</dt>
                    <dd className="mt-0.5 line-clamp-2 break-all text-meta leading-5 text-ink-2" title={gateway.models || undefined}>
                      {gateway.models || copy.common.none}
                    </dd>
                  </div>
                </dl>

                <div className="mt-auto flex items-center justify-between gap-3 border-t border-line pt-3">
                  <ProbeCell probe={gateway.probe} />
                  <span className="shrink-0 text-meta font-medium text-brand-ink transition-transform group-hover:translate-x-0.5">
                    {page.gateways.open} →
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <Section className="mt-6" title={page.requests.title} hint={requests.length}>
        {requests.length === 0 ? (
          <div className="mt-4">
            <Empty title={page.requests.empty} reason={page.requests.emptyReason} />
          </div>
        ) : (
          <Table minWidth={720} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{page.requests.columns.time}</TableHeaderCell>
                <TableHeaderCell>{page.requests.columns.model}</TableHeaderCell>
                <TableHeaderCell numeric>{page.requests.columns.duration}</TableHeaderCell>
                <TableHeaderCell>{page.requests.columns.stream}</TableHeaderCell>
                <TableHeaderCell numeric>{page.requests.columns.tokens}</TableHeaderCell>
                <TableHeaderCell numeric>{page.requests.columns.quota}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {requests.map((request, index) => (
                <TableRow key={`${request.t}-${request.model}-${index}`} interactive={false}>
                  <TableCell className="whitespace-nowrap text-ink-2">{formatDateTime(request.t)}</TableCell>
                  <TableCell className="max-w-[180px] truncate font-mono text-ink-2" title={request.model}>
                    {request.model}
                  </TableCell>
                  <TableCell numeric className="tabular-nums">
                    {request.sec}s
                  </TableCell>
                  <TableCell>
                    <Tag tone={request.stream ? 'brand' : 'neutral'}>
                      {request.stream ? page.requests.streamYes : page.requests.streamNo}
                    </Tag>
                  </TableCell>
                  <TableCell numeric className="tabular-nums text-ink-2">
                    {request.pt}→{request.ct}
                  </TableCell>
                  <TableCell numeric className="tabular-nums text-ink-2">
                    {request.quota}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
    </>
  )
}

function QuotaMeter({
  label,
  percent,
  hint,
  missingHint,
}: {
  label: string
  percent?: number | null
  hint?: string
  missingHint: string
}) {
  const value = presentNumber(percent)
  const detail = hint ?? (value === undefined ? missingHint : undefined)
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-meta leading-5 text-ink-3">{label}</span>
        <span
          className={cn(
            'text-title font-semibold tabular-nums',
            value !== undefined && value <= 30 ? 'text-warn-ink' : 'text-ink',
          )}
        >
          {value !== undefined ? `${value}%` : copy.common.none}
        </span>
      </div>
      <QuotaBar percent={value} />
      {detail ? <p className="mt-1 text-meta leading-5 text-ink-3">{detail}</p> : null}
    </div>
  )
}

function ChannelStateTag({ status }: { status?: number }) {
  if (status === 1) return <Tag tone="success" dot className="whitespace-nowrap">{page.gateways.states.on}</Tag>
  if (status === 2) return <Tag tone="neutral" className="whitespace-nowrap">{page.gateways.states.manual}</Tag>
  if (status === 3) return <Tag tone="danger" dot className="whitespace-nowrap">{page.gateways.states.auto}</Tag>
  return <Tag tone="neutral" className="whitespace-nowrap">—</Tag>
}

function ProbeCell({ probe }: { probe?: GatewayProbe }) {
  if (!probe) return <span className="text-ink-3">—</span>
  if (!probe.ok || probe.code <= 0) {
    return <StatusDot level="offline" label={page.gateways.unreachable} showLabel />
  }
  const level = probe.code >= 400 ? 'degraded' : 'available'
  return <StatusDot level={level} label={`HTTP ${probe.code} · ${probe.ms}ms`} showLabel className="whitespace-nowrap" />
}
