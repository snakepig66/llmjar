/**
 * Buyer usage analytics data access.
 *
 * GET /api/log/self/analytics?days=N (controller/log_analytics.go) aggregates
 * the signed-in caller's own settled consumption logs (type = consume) by
 * Asia/Shanghai calendar day and model:
 *  - range: { days, from, to } with YYYY-MM-DD boundaries; `to` is today and
 *    `from` is the earliest day, both inclusive
 *  - totals / daily / models: requests, quota, prompt_tokens,
 *    completion_tokens, total_tokens; daily zero-fills every day in the window
 *  - models_other: aggregate of the models outside the top 20 (all zero when
 *    nothing was truncated), so sum(models) + models_other == totals
 *  - truncated: true when models was cut to the top 20 by quota
 *  - generated_at: RFC 3339 time the aggregation ran
 *
 * quota is raw accounting quota (SUM(logs.quota)), not currency. Convert it
 * with the site quota_per_unit (GET /api/status) before formatYuan so the
 * analytics spend matches the usage records on every deployment.
 */
import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

/** The three ranges the page offers; all sit inside the backend's 1..90 limit. */
export const ANALYTICS_RANGE_DAYS = [7, 30, 90] as const
export type AnalyticsDays = (typeof ANALYTICS_RANGE_DAYS)[number]

/** One counter bucket; every aggregation row uses the same fields. */
export interface AnalyticsCounters {
  requests: number
  quota: number
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

export interface AnalyticsDailyPoint extends AnalyticsCounters {
  date: string
}

export interface AnalyticsModelRow extends AnalyticsCounters {
  model: string
}

export interface AnalyticsRange {
  days: number
  from: string
  to: string
}

export interface AnalyticsReport {
  range: AnalyticsRange
  totals: AnalyticsCounters
  daily: AnalyticsDailyPoint[]
  models: AnalyticsModelRow[]
  models_other: AnalyticsCounters
  generated_at: string
  truncated: boolean
}

/** Production QUOTA_PER_UNIT (1 元 = 1,000,000 quota); fallback when /status fails. */
export const DEFAULT_QUOTA_PER_UNIT = 1_000_000

/** GET /api/log/self/analytics?days=N — one query per selected range. */
export const analyticsQuery = (days: number) =>
  queryOptions({
    queryKey: ['console', 'analytics', days],
    queryFn: () => api.get<AnalyticsReport>('/log/self/analytics', { query: { days } }),
    staleTime: 60_000,
  })

/**
 * quota_per_unit from GET /api/status, the same source the operator log pages
 * read, so quota -> 微元 conversion follows the deployment rather than a
 * hard-coded 1:1 assumption. Resolves to the production default on failure.
 */
export const quotaPerUnitQuery = () =>
  queryOptions({
    queryKey: ['site', 'quota-per-unit'],
    queryFn: async (): Promise<number> => {
      try {
        const raw = await api.get<Record<string, unknown>>('/status')
        const value = Number(raw?.quota_per_unit)
        return Number.isFinite(value) && value > 0 ? value : DEFAULT_QUOTA_PER_UNIT
      } catch {
        return DEFAULT_QUOTA_PER_UNIT
      }
    },
    staleTime: 5 * 60_000,
  })
