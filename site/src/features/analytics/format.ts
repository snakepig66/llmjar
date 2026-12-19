/**
 * Pure data shaping for the usage analytics page.
 *
 * The page reuses the console overview's UsageChart, which expects the
 * marketplace stats row shape (`total_debit_micro` for spend, `tokens` for the
 * total). These helpers keep that adaptation and the model ranking out of the
 * component so both can be tested directly.
 */
import { quotaToMicro } from '@/features/console/referrals-api'
import type { UsageDayStat } from '@/features/console/types'

import type { AnalyticsCounters, AnalyticsDailyPoint, AnalyticsModelRow } from './api'

/** Which metric orders the model distribution rows. */
export type ModelSort = 'spend' | 'requests'

export interface ModelDistributionRow extends AnalyticsCounters {
  /** Stable React key; the tail bucket uses `__other__` so a real model named "other" stays distinct. */
  key: string
  model: string
  isOther: boolean
}

/**
 * Adapt analytics day rows to the UsageChart series. Spend is converted from
 * raw quota to 微元 with the site ratio, matching the usage records the chart
 * links to; tokens uses the backend's total_tokens (prompt + completion).
 */
export function dailyToChartSeries(
  daily: readonly AnalyticsDailyPoint[],
  quotaPerUnit: number,
): UsageDayStat[] {
  return daily.map((day) => ({
    date: day.date,
    requests: day.requests,
    input_tokens: day.prompt_tokens,
    output_tokens: day.completion_tokens,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    tokens: day.total_tokens,
    total_debit_micro: quotaToMicro(day.quota, quotaPerUnit),
    saved_micro: 0,
  }))
}

/**
 * Rank models by the selected metric (descending; ties broken by the other
 * metric, then name). The "other" tail bucket is appended last when it holds
 * any usage, because it aggregates several models rather than competing with
 * one of them.
 */
export function buildModelRows(
  models: readonly AnalyticsModelRow[],
  other: AnalyticsCounters | undefined,
  sort: ModelSort,
): ModelDistributionRow[] {
  const rows: ModelDistributionRow[] = models.map((row) => ({
    ...row,
    key: row.model,
    isOther: false,
  }))
  rows.sort((a, b) => {
    const primary = sort === 'requests' ? b.requests - a.requests : b.quota - a.quota
    const secondary = sort === 'requests' ? b.quota - a.quota : b.requests - a.requests
    return primary || secondary || a.model.localeCompare(b.model)
  })
  const otherHasUsage =
    other !== undefined &&
    (other.requests > 0 ||
      other.quota > 0 ||
      other.prompt_tokens > 0 ||
      other.completion_tokens > 0 ||
      other.total_tokens > 0)
  if (otherHasUsage && other) {
    rows.push({
      ...other,
      key: '__other__',
      model: 'other',
      isOther: true,
    })
  }
  return rows
}
