import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'

import { copy } from '@/copy'
import { ErrorBlock, Section, Skeleton, StatSkeleton } from '@/features/console/components/DataState'
import { UsageChart, type UsageMetric } from '@/features/console/components/UsageChart'
import type { RecordDatePreset } from '@/features/records/filters'
import { formatDateTime } from '@/lib/time'
import { Empty, PageHeader, Segmented, buttonClasses } from '@/ui'

import {
  ANALYTICS_RANGE_DAYS,
  DEFAULT_QUOTA_PER_UNIT,
  analyticsQuery,
  quotaPerUnitQuery,
  type AnalyticsDays,
} from '../api'
import { buildModelRows, dailyToChartSeries, type ModelSort } from '../format'
import { ModelDistribution } from './ModelDistribution'
import { OverviewStats } from './OverviewStats'

const page = copy.pages.consoleAnalytics

const RANGE_OPTIONS = ANALYTICS_RANGE_DAYS.map((days) => ({
  value: String(days),
  label: page.range.days(days),
}))

const TREND_METRIC_OPTIONS: { value: UsageMetric; label: string }[] = [
  { value: 'requests', label: page.chart.requests },
  { value: 'spend', label: page.chart.spend },
  { value: 'tokens', label: page.chart.tokens },
]

const MODEL_SORT_OPTIONS: { value: ModelSort; label: string }[] = [
  { value: 'spend', label: page.models.sortSpend },
  { value: 'requests', label: page.models.sortRequests },
]

interface RecordsSearch {
  view: 'usage'
  preset: RecordDatePreset
  start?: number
  end?: number
  page: number
  page_size: number
}

/**
 * Buyer usage analytics page: range switch, five window totals, the daily
 * trend curve and the top-model ranking. All data comes from
 * GET /api/log/self/analytics; nothing is estimated client-side.
 */
export function AnalyticsPage() {
  const [days, setDays] = useState<AnalyticsDays>(7)
  const [trendMetric, setTrendMetric] = useState<UsageMetric>('requests')
  const [modelSort, setModelSort] = useState<ModelSort>('spend')
  const report = useQuery(analyticsQuery(days))
  const status = useQuery(quotaPerUnitQuery())
  const quotaPerUnit = status.data ?? DEFAULT_QUOTA_PER_UNIT
  const pending = report.isPending || status.isPending
  const data = report.data

  const chartSeries = useMemo(
    () => (data ? dailyToChartSeries(data.daily, quotaPerUnit) : []),
    [data, quotaPerUnit],
  )
  const modelRows = useMemo(
    () => (data ? buildModelRows(data.models, data.models_other, modelSort) : []),
    [data, modelSort],
  )

  // The usage records list uses rolling windows for 7/30 days; a 90-day
  // window has no preset, so it opens as the custom range covering the same
  // Asia/Shanghai days as the analytics report.
  const recordsSearch = useMemo((): RecordsSearch => {
    if (days === 7) return { view: 'usage', preset: '7d', page: 1, page_size: 20 }
    if (days === 30) return { view: 'usage', preset: '30d', page: 1, page_size: 20 }
    const startMs = data ? Date.parse(`${data.range.from}T00:00:00+08:00`) : NaN
    const endMs = data ? Date.parse(`${data.range.to}T23:59:59+08:00`) : NaN
    return {
      view: 'usage',
      preset: 'custom',
      start: Number.isFinite(startMs) ? Math.floor(startMs / 1000) : undefined,
      end: Number.isFinite(endMs) ? Math.floor(endMs / 1000) : undefined,
      page: 1,
      page_size: 20,
    }
  }, [days, data])

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <Link
            to="/console/records"
            search={recordsSearch}
            className={buttonClasses('secondary', 'sm')}
          >
            {page.viewRecords}
          </Link>
        }
      />

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <Segmented
          size="sm"
          ariaLabel={page.range.aria}
          value={String(days)}
          onChange={(value) => setDays(Number(value) as AnalyticsDays)}
          options={RANGE_OPTIONS}
        />
        {data ? (
          <span className="text-meta tabular-nums text-ink-3">
            {page.range.hint(data.range.from, data.range.to)}
          </span>
        ) : null}
      </div>

      {pending ? (
        <div
          className="mt-5 space-y-6"
          aria-busy="true"
          aria-label={copy.pages.consoleShared.loading}
        >
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
            {Array.from({ length: 5 }, (_, index) => (
              <div key={index} className="min-w-0 card p-5">
                <StatSkeleton />
              </div>
            ))}
          </div>
          <div className="card p-6">
            <Skeleton className="h-[220px] w-full" />
          </div>
          <div className="card p-6">
            <Skeleton className="h-40 w-full" />
          </div>
        </div>
      ) : report.isError ? (
        <ErrorBlock className="mt-5" error={report.error} onRetry={() => void report.refetch()} />
      ) : data ? (
        <>
          <div className="mt-5">
            <OverviewStats report={data} quotaPerUnit={quotaPerUnit} />
          </div>

          <Section
            className="mt-6"
            title={page.chart.title}
            hint={page.chart.hint(days)}
            action={
              <Segmented
                size="sm"
                ariaLabel={page.chart.metricAria}
                value={trendMetric}
                onChange={(value) => setTrendMetric(value as UsageMetric)}
                options={TREND_METRIC_OPTIONS}
              />
            }
          >
            {data.totals.requests === 0 ? (
              <Empty
                title={page.chart.emptyTitle}
                reason={page.chart.emptyReason}
                next={page.chart.emptyNext}
                action={
                  <Link
                    to="/console/keys"
                    search={{ create: 1 }}
                    className={buttonClasses('secondary', 'sm')}
                  >
                    {copy.pages.consoleKeys.create}
                  </Link>
                }
              />
            ) : (
              <UsageChart items={chartSeries} metric={trendMetric} />
            )}
          </Section>

          <Section
            className="mt-6"
            title={page.models.title}
            hint={page.models.hint}
            action={
              <Segmented
                size="sm"
                ariaLabel={page.models.sortAria}
                value={modelSort}
                onChange={(value) => setModelSort(value as ModelSort)}
                options={MODEL_SORT_OPTIONS}
              />
            }
          >
            {modelRows.length === 0 ? (
              <Empty
                title={page.models.emptyTitle}
                reason={page.models.emptyReason}
                next={page.models.emptyNext}
              />
            ) : (
              <ModelDistribution
                rows={modelRows}
                sort={modelSort}
                quotaPerUnit={quotaPerUnit}
                truncated={data.truncated}
              />
            )}
          </Section>

          {data.generated_at ? (
            <p className="mt-4 text-right text-meta tabular-nums text-ink-3">
              {page.updatedAt(formatDateTime(data.generated_at))}
            </p>
          ) : null}
        </>
      ) : null}
    </>
  )
}
