/**
 * 站点账本 · 汇总卡（总收入 / 总支出 / 净额 / 条目数）。
 *
 * 数据来自 GET /api/site-ledger/summary，筛选条件与账目列表一致；金额是
 * 带符号整数分，收入与支出由后端返回正数绝对值，净额 = 收入 − 支出。
 * 展示复用 lib/money 的 formatYuan（1 分 = 10_000 微元）。
 */

import { copy } from '@/copy'
import { Stat, StatSkeleton, type StatTone } from '@/ui'

import { ErrorBlock } from './components'
import {
  formatCents,
  formatSignedCents,
  type LedgerSummary,
} from './site-ledger-api'

const page = copy.pages.adminSiteLedger
const summary = page.summary
const countFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })

export interface LedgerSummaryCardsProps {
  summary: LedgerSummary | undefined
  pending: boolean
  error: unknown
  onRetry: () => void
}

export function LedgerSummaryCards(props: LedgerSummaryCardsProps) {
  if (props.error) {
    return <ErrorBlock error={props.error} onRetry={props.onRetry} />
  }

  if (props.pending || !props.summary) {
    return (
      <div
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
        aria-busy="true"
        aria-label={copy.pages.adminCommon.loading}
      >
        {Array.from({ length: 4 }, (_, index) => (
          <section key={index} className="glass p-5">
            <StatSkeleton />
          </section>
        ))}
      </div>
    )
  }

  const data = props.summary
  let netTone: StatTone = 'default'
  if (data.net_cents < 0n) netTone = 'danger'
  else if (data.net_cents > 0n) netTone = 'success'

  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-label={summary.aria}>
      <section className="glass p-5">
        <Stat
          label={summary.income}
          value={formatCents(data.total_income_cents)}
          hint={summary.incomeHint}
        />
      </section>
      <section className="glass p-5">
        <Stat
          label={summary.expense}
          value={formatCents(data.total_expense_cents)}
          hint={summary.expenseHint}
        />
      </section>
      <section className="glass p-5">
        <Stat
          label={summary.net}
          value={formatSignedCents(data.net_cents)}
          hint={summary.netHint}
          tone={netTone}
        />
      </section>
      <section className="glass p-5">
        <Stat
          label={summary.count}
          value={countFormat.format(data.total_count)}
          hint={summary.countHint}
        />
      </section>
    </div>
  )
}
