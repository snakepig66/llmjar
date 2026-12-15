// Direct installer paths keep only the line chart, grid, tooltip and canvas
// renderer in the chunk. The barrel modules re-export every chart, which
// defeats tree-shaking for this small dashboard chart.
import 'echarts/lib/chart/line'
import 'echarts/lib/component/grid'
import 'echarts/lib/component/tooltip'
import { CanvasRenderer } from 'echarts/renderers'
import { init, use, type EChartsType } from 'echarts/core'

use(CanvasRenderer)
import { useEffect, useRef } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { readTokenColor, useTheme } from '@/lib/theme'

import type { UsageDayStat } from '../types'

interface TooltipParam {
  dataIndex: number
}

/** Which daily series the curve plots. */
export type UsageMetric = 'requests' | 'spend' | 'tokens'

const compact = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 })

function metricValue(item: UsageDayStat, metric: UsageMetric): number {
  if (metric === 'spend') return Number(item.total_debit_micro) || 0
  if (metric === 'tokens') return item.tokens
  return item.requests
}

function axisText(value: number, metric: UsageMetric): string {
  if (metric === 'spend') return `¥${compact.format(value / 1_000_000)}`
  return compact.format(value)
}

function tooltipHtml(item: UsageDayStat): string {
  const t = copy.pages.console.chart
  return [
    `<div style="font-weight:600;color:#fff;margin-bottom:4px">${item.date}</div>`,
    `<div style="color:rgba(255,255,255,0.85)">${t.requests} ${item.requests}</div>`,
    `<div style="color:rgba(255,255,255,0.85)">${t.spend} ${formatYuan(item.total_debit_micro, 2)}</div>`,
    `<div style="color:rgba(255,255,255,0.85)">${t.tokens} ${compact.format(item.tokens)}</div>`,
  ].join('')
}

/** Daily trend area curve for one metric, rendered on demand. */
export function UsageChart({ items, metric }: { items: UsageDayStat[]; metric: UsageMetric }) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const { dark } = useTheme()

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const surface = readTokenColor('--color-surface', '#ffffff')
    const line = readTokenColor('--color-line', '#e2e8f0')
    const subtle = readTokenColor('--color-bg-subtle', '#eef2f8')
    const ink3 = readTokenColor('--color-ink-3', '#64748b')
    const brand = readTokenColor('--color-brand', '#3b5bff')

    let chart: EChartsType | null = null
    try {
      chart = init(host, undefined, { renderer: 'canvas' })
      chart.setOption({
        animationDuration: 240,
        grid: { left: 6, right: 12, top: 20, bottom: 4, containLabel: true },
        tooltip: {
          trigger: 'axis',
          axisPointer: {
            type: 'line',
            lineStyle: { color: 'rgba(59, 91, 255, 0.35)', width: 1, type: 'dashed' },
          },
          backgroundColor: '#0b0f19',
          borderColor: 'rgba(255,255,255,0.12)',
          borderWidth: 1,
          padding: [10, 12],
          extraCssText: 'border-radius:12px;box-shadow:0 12px 28px rgba(15,23,42,0.28);',
          textStyle: { color: '#f8fafc', fontSize: 12 },
          formatter: (params: unknown) => {
            const list = Array.isArray(params) ? (params as TooltipParam[]) : []
            const index = list[0]?.dataIndex ?? -1
            const item = items[index]
            return item ? tooltipHtml(item) : ''
          },
        },
        xAxis: {
          type: 'category',
          boundaryGap: false,
          data: items.map((item) => item.date.slice(5)),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: line } },
          axisLabel: { color: ink3, fontSize: 12 },
        },
        yAxis: {
          type: 'value',
          minInterval: 1,
          axisLabel: { color: ink3, fontSize: 12, formatter: (value: number) => axisText(value, metric) },
          splitLine: { lineStyle: { color: subtle, type: [3, 3] } },
        },
        series: [
          {
            name: copy.pages.console.chart[metric],
            type: 'line',
            smooth: 0.38,
            symbol: 'circle',
            symbolSize: 6,
            showSymbol: false,
            data: items.map((item) => metricValue(item, metric)),
            lineStyle: { width: 2.5, color: brand },
            itemStyle: { color: brand, borderColor: surface, borderWidth: 2 },
            areaStyle: {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: 'rgba(59, 91, 255, 0.24)' },
                  { offset: 1, color: 'rgba(59, 91, 255, 0.01)' },
                ],
              },
            },
          },
        ],
      })
    } catch {
      // A browser without canvas support simply shows the empty host box;
      // the numeric summary stays available in the recent-requests table.
    }

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => chart?.resize())
      observer.observe(host)
    }

    return () => {
      observer?.disconnect()
      chart?.dispose()
      chart = null
    }
  }, [items, metric, dark])

  return (
    <div
      ref={hostRef}
      className="h-[220px] w-full"
      role="img"
      aria-label={copy.pages.console.chart.aria(copy.pages.console.chart[metric])}
    />
  )
}
