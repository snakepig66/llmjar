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

import type { UsageDayStat } from '../types'

interface TooltipParam {
  dataIndex: number
}

function tooltipHtml(item: UsageDayStat): string {
  return [
    `<div style="font-weight:600;color:#fff;margin-bottom:4px">${item.date}</div>`,
    `<div style="color:rgba(255,255,255,0.85)">${copy.pages.console.chart.requests} ${item.requests}</div>`,
    `<div style="color:rgba(255,255,255,0.85)">${copy.pages.console.chart.spend} ${formatYuan(item.total_debit_micro, 2)}</div>`,
  ].join('')
}

/** Seven-day request trend area curve, rendered on demand. */
export function UsageChart({ items }: { items: UsageDayStat[] }) {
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
          axisLine: { lineStyle: { color: '#e2e8f0' } },
          axisLabel: { color: '#64748b', fontSize: 12 },
        },
        yAxis: {
          type: 'value',
          minInterval: 1,
          axisLabel: { color: '#64748b', fontSize: 12 },
          splitLine: { lineStyle: { color: '#eef2f8', type: [3, 3] } },
        },
        series: [
          {
            name: copy.pages.console.chart.requests,
            type: 'line',
            smooth: 0.38,
            symbol: 'circle',
            symbolSize: 6,
            showSymbol: false,
            data: items.map((item) => item.requests),
            lineStyle: { width: 2.5, color: '#3b5bff' },
            itemStyle: { color: '#3b5bff', borderColor: '#ffffff', borderWidth: 2 },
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
  }, [items])

  return (
    <div
      ref={hostRef}
      className="h-[220px] w-full"
      role="img"
      aria-label={copy.pages.console.chart.aria}
    />
  )
}
