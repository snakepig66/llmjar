import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { copy } from '@/copy'
import { formatCount } from '@/features/market/format'
import {
  publicLiveStatsQuery,
  type PublicLiveIncident,
  type PublicLivePoint,
} from '@/features/market/api'
import { readTokenColor, useTheme } from '@/lib/theme'
import { formatTime } from '@/lib/time'
import { Stat, Tag } from '@/ui'

const compactFormatter = new Intl.NumberFormat('zh-CN', {
  notation: 'compact',
  maximumFractionDigits: 1,
})

function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return compactFormatter.format(value)
}

function minuteLabel(minute: number): string {
  return formatTime(minute)
}

function LiveChart({ points }: { points: PublicLivePoint[] }) {
  const container = useRef<HTMLDivElement | null>(null)
  const liveCopy = copy.pages.home.live
  const { dark } = useTheme()

  useEffect(() => {
    let disposed = false
    let chart: import('echarts/core').EChartsType | null = null
    let observer: ResizeObserver | null = null

    const surface = readTokenColor('--color-surface', '#ffffff')
    const line = readTokenColor('--color-line', '#eceef2')
    const ink2 = readTokenColor('--color-ink-2', '#4b5160')
    const ink3 = readTokenColor('--color-ink-3', '#8a909c')
    const brand = readTokenColor('--color-brand', '#4d6bfe')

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
        renderers.SVGRenderer,
      ])
      if (disposed || !container.current) return

      chart = core.init(container.current, undefined, { renderer: 'svg' })
      chart.setOption({
        animationDuration: 180,
        grid: { left: 4, right: 8, top: 14, bottom: 30, containLabel: true },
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
          data: points.map((point) => minuteLabel(point.minute)),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: line } },
          axisLabel: { color: ink3, fontSize: 11, interval: 9 },
        },
        yAxis: {
          type: 'value',
          minInterval: 1,
          splitLine: { lineStyle: { color: line } },
          axisLabel: { color: ink3, fontSize: 11 },
        },
        series: [
          {
            name: liveCopy.normal,
            type: 'bar',
            stack: 'requests',
            data: points.map((point) => Math.max(0, point.requests - point.abnormal)),
            barMaxWidth: 12,
            itemStyle: { color: brand },
          },
          {
            name: liveCopy.abnormalSeries,
            type: 'bar',
            stack: 'requests',
            data: points.map((point) => point.abnormal),
            barMaxWidth: 12,
            itemStyle: { color: '#f27272', borderRadius: [3, 3, 0, 0] },
          },
        ],
      })

      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => chart?.resize())
        observer.observe(container.current)
      }
    })()

    return () => {
      disposed = true
      observer?.disconnect()
      chart?.dispose()
    }
  }, [liveCopy.abnormalSeries, liveCopy.normal, points, dark])

  return <div ref={container} className="h-full min-h-[260px] w-full" role="img" aria-label={liveCopy.chartTitle} />
}

export function PublicLivePanel() {
  const liveCopy = copy.pages.home.live
  const live = useQuery({
    ...publicLiveStatsQuery(),
    refetchInterval: 5_000,
    refetchIntervalInBackground: true,
  })

  if (live.isError) return null

  if (live.isPending || !live.data) {
    return (
      <section className="py-10" aria-busy="true">
        <div className="mx-auto w-full max-w-[1200px] px-5 sm:px-6">
          <div className="glass h-[330px] animate-pulse rounded-lg" />
        </div>
      </section>
    )
  }

  const data = live.data
  const successRate = data.success_rate_milli >= 0 ? `${(data.success_rate_milli / 10).toFixed(1)}%` : '—'
  const tone = data.abnormal_requests > 0 ? 'warning' : 'success'

  return (
    <section className="py-10 sm:py-12">
      <div className="mx-auto w-full max-w-[1240px] px-5 sm:px-6">
        <div className="card rounded-2xl p-5 sm:p-7">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-h2 font-semibold leading-snug tracking-tight text-ink">
                  {liveCopy.title}
                </h2>
                <Tag tone={data.abnormal_requests > 0 ? 'warning' : 'success'} dot>
                  LIVE
                </Tag>
              </div>
              <p className="mt-2 text-body leading-6 text-ink-2">{liveCopy.lead}</p>
            </div>
            <p className="text-meta text-ink-3">{liveCopy.updated(formatTime(data.generated_at))}</p>
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Stat label={liveCopy.tokensToday} value={formatCompact(data.today_tokens)} hint={formatCount(data.today_tokens)} />
            <Stat label={liveCopy.requestsToday} value={formatCount(data.today_requests)} />
            <Stat label={liveCopy.successRate} value={successRate} tone={tone} />
            <Stat label={liveCopy.abnormal} value={formatCount(data.abnormal_requests)} tone={data.abnormal_requests > 0 ? 'danger' : 'default'} />
          </div>

          <div className="mt-7 grid gap-6 lg:grid-cols-[1.5fr_1fr]">
            <div className="flex min-w-0 flex-col">
              <h3 className="text-body font-semibold text-ink">{liveCopy.chartTitle}</h3>
              <div className="mt-3 min-h-0 flex-1">
                <LiveChart points={data.series} />
              </div>
            </div>

            <div className="flex min-w-0 flex-col">
              <h3 className="text-body font-semibold text-ink">{liveCopy.incidentsTitle}</h3>
              {data.incidents.length === 0 ? (
                <div className="mt-3 rounded-md border border-emerald-200/70 bg-emerald-50 px-4 py-5 text-meta text-emerald-700">
                  {liveCopy.noIncidents}
                </div>
              ) : (
                <IncidentList incidents={data.incidents} />
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

const INCIDENTS_SHOWN = 4

/**
 * Abnormal-request notices as compact single rows. At most INCIDENTS_SHOWN are
 * visible; the rest sit behind a "more" toggle so a run of similar notices
 * cannot stretch the panel far below the chart.
 */
function IncidentList({ incidents }: { incidents: PublicLiveIncident[] }) {
  const liveCopy = copy.pages.home.live
  const [expanded, setExpanded] = useState(false)
  const shown = expanded ? incidents : incidents.slice(0, INCIDENTS_SHOWN)
  const hidden = incidents.length - INCIDENTS_SHOWN

  return (
    <>
      <ul className="mt-3 shrink-0 space-y-1.5">
        {shown.map((incident) => (
          <li
            key={`${incident.created_at}-${incident.model}-${incident.kind}`}
            className="flex items-center gap-3 rounded-md bg-surface/75 px-3 py-2 ring-1 ring-inset ring-line"
          >
            <Tag tone={incident.kind === 'stream_error' ? 'danger' : 'warning'} dot className="shrink-0">
              {liveCopy.kinds[incident.kind]}
            </Tag>
            <span className="min-w-0 flex-1 truncate text-meta font-medium text-ink" title={incident.model}>
              {incident.model}
            </span>
            <time className="shrink-0 text-caption tabular-nums text-ink-3" dateTime={new Date(incident.created_at * 1000).toISOString()}>
              {formatTime(incident.created_at)}
            </time>
          </li>
        ))}
      </ul>
      {!expanded && hidden > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="mt-auto flex w-full items-center justify-center gap-1 rounded-md border border-dashed border-line-strong px-3 py-2 text-meta text-ink-3 transition-colors hover:border-brand/40 hover:bg-surface/80 hover:text-ink"
        >
          {liveCopy.moreIncidents(hidden)}
        </button>
      ) : null}
    </>
  )
}
