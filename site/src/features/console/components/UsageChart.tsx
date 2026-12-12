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
import {
  axisLabel,
  categoryAxis,
  chartColor,
  darkTooltip,
  valueAxis,
} from '@/lib/chart-theme'
import { formatYuan } from '@/lib/money'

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

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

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
            lineStyle: { color: chartColor.brandPointer, width: 1, type: 'dashed' },
          },
          ...darkTooltip,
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
          ...categoryAxis,
          axisLabel: axisLabel(),
        },
        yAxis: {
          type: 'value',
          minInterval: 1,
          ...valueAxis,
          splitLine: { lineStyle: { color: chartColor.lineSoft, type: [3, 3] } },
          axisLabel: { ...axisLabel(), formatter: (value: number) => axisText(value, metric) },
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
            lineStyle: { width: 2.5, color: chartColor.brand },
            itemStyle: { color: chartColor.brand, borderColor: chartColor.surface, borderWidth: 2 },
            areaStyle: {
              color: {
                type: 'linear',
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: chartColor.brandAreaTop },
                  { offset: 1, color: chartColor.brandAreaBottom },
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
  }, [items, metric])

  return (
    <div
      ref={hostRef}
      className="h-[220px] w-full"
      role="img"
      aria-label={copy.pages.console.chart.aria(copy.pages.console.chart[metric])}
    />
  )
}
