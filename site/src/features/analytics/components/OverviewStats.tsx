import { copy } from '@/copy'
import { formatCount } from '@/features/console/format'
import { quotaToMicro } from '@/features/console/referrals-api'
import { formatYuan } from '@/lib/money'
import { Stat } from '@/ui'

import type { AnalyticsReport } from '../api'

const page = copy.pages.consoleAnalytics

/** The five totals of the selected window: requests, spend, prompt, completion and total tokens. */
export function OverviewStats({
  report,
  quotaPerUnit,
}: {
  report: AnalyticsReport
  quotaPerUnit: number
}) {
  const totals = report.totals
  const cards = [
    {
      label: page.stats.requests,
      value: formatCount(totals.requests),
      hint: page.stats.requestsHint,
    },
    {
      label: page.stats.spend,
      value: formatYuan(quotaToMicro(totals.quota, quotaPerUnit), 2),
      hint: page.stats.spendHint,
    },
    {
      label: page.stats.promptTokens,
      value: formatCount(totals.prompt_tokens),
      hint: page.stats.promptTokensHint,
    },
    {
      label: page.stats.completionTokens,
      value: formatCount(totals.completion_tokens),
      hint: page.stats.completionTokensHint,
    },
    {
      label: page.stats.totalTokens,
      value: formatCount(totals.total_tokens),
      hint: page.stats.totalTokensHint,
    },
  ]

  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      {cards.map((card) => (
        <div key={card.label} className="min-w-0 card p-5">
          <Stat label={card.label} value={card.value} hint={card.hint} />
        </div>
      ))}
    </div>
  )
}
