import { copy } from '@/copy'
import { formatCount } from '@/features/console/format'
import { quotaToMicro } from '@/features/console/referrals-api'
import { formatYuan } from '@/lib/money'
import { ModelName } from '@/ui'

import type { ModelDistributionRow, ModelSort } from '../format'

const page = copy.pages.consoleAnalytics

export interface ModelDistributionProps {
  /** Rows already ordered by the page's selected sort. */
  rows: ModelDistributionRow[]
  sort: ModelSort
  quotaPerUnit: number
  /** Backend reported models outside the top list and included them in models_other. */
  truncated: boolean
}

/**
 * Top model ranking as an accessible ordered list with a proportionate bar.
 * The bar is decorative (aria-hidden); the model name, spend, requests and
 * tokens are real text in every row, so no value depends on the bar alone.
 */
export function ModelDistribution(props: ModelDistributionProps) {
  const metricValue = (row: ModelDistributionRow): number =>
    props.sort === 'requests' ? row.requests : row.quota
  const max = Math.max(0, ...props.rows.map(metricValue))
  const topModelCount = props.rows.filter((row) => !row.isOther).length

  return (
    <>
      {props.truncated ? (
        <p className="mb-3 text-meta text-ink-3">{page.models.truncated(topModelCount)}</p>
      ) : null}
      <ol aria-label={page.models.listAria} className="space-y-4">
        {props.rows.map((row) => {
          const value = metricValue(row)
          const percent =
            value <= 0 || max <= 0
              ? 0
              : Math.min(100, Math.max(2, Math.round((value / max) * 100)))
          const spend = formatYuan(quotaToMicro(row.quota, props.quotaPerUnit), 4)
          return (
            <li key={row.key}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-body font-medium text-ink">
                  {row.isOther ? page.models.other : <ModelName model={row.model} size="sm" />}
                </span>
                <span className="shrink-0 tabular-nums text-body font-semibold text-ink">
                  {props.sort === 'spend' ? spend : formatCount(row.requests)}
                </span>
              </div>
              <div
                className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-bg-subtle"
                aria-hidden="true"
              >
                <div className="h-full rounded-full bg-brand" style={{ width: `${percent}%` }} />
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta tabular-nums text-ink-3">
                {props.sort === 'spend' ? (
                  <span>
                    {page.models.requests}：{formatCount(row.requests)}
                  </span>
                ) : (
                  <span>
                    {page.models.spend}：{spend}
                  </span>
                )}
                <span>
                  {page.models.tokens}：{formatCount(row.total_tokens)}
                </span>
              </div>
            </li>
          )
        })}
      </ol>
    </>
  )
}
