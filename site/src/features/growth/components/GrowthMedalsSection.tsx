/**
 * 成长与权益 · 荣誉勋章。
 *
 * 数据随 GET /api/user/growth 一起返回（medals / earned_medals）：后端只下发
 * 运营启用的勋章，并按当前成长值标注 earned。勋章是纯展示的荣誉，不会发放
 * 额度、折扣或其它权益；达到门槛自动点亮，成长值回落后同一枚勋章会重新变灰。
 */

import { useQuery } from '@tanstack/react-query'

import { copy } from '@/copy'
import { formatCount } from '@/features/console/format'
import {
  ErrorBlock,
  Section,
  TableSkeleton,
} from '@/features/console/components/DataState'
import { Empty, Tag } from '@/ui'

import { growthStatusQuery } from '../api'
import { growthErrorMessage } from '../errors'

const page = copy.pages.consoleGrowth
const medalsCopy = page.medals

export function GrowthMedalsSection() {
  const statusQuery = useQuery(growthStatusQuery())
  const status = statusQuery.data

  let body
  if (statusQuery.isPending) {
    body = <TableSkeleton rows={2} columns={3} />
  } else if (statusQuery.isError) {
    body = (
      <ErrorBlock
        error={statusQuery.error}
        message={growthErrorMessage(statusQuery.error)}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  } else if (!status || status.medals.length === 0) {
    body = (
      <Empty
        title={medalsCopy.emptyTitle}
        reason={medalsCopy.emptyReason}
        next={medalsCopy.emptyNext}
      />
    )
  } else {
    body = (
      <>
        <p className="mb-3 text-meta tabular-nums text-ink-3">
          {medalsCopy.earnedCount(status.earned_medals, status.medals.length)}
        </p>
        <ul className="grid gap-3 sm:grid-cols-2">
          {status.medals.map((medal) => (
            <li
              key={medal.code}
              className={
                medal.earned
                  ? 'flex items-start gap-3 rounded-lg border border-brand/30 bg-brand-soft p-4'
                  : 'flex items-start gap-3 rounded-lg border border-line bg-surface/60 p-4 opacity-75'
              }
            >
              <span aria-hidden="true" className="text-h2 leading-none">
                {medal.icon || '🏅'}
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-body font-medium text-ink">{medal.name}</span>
                  <Tag tone={medal.earned ? 'brand' : 'neutral'}>
                    {medal.earned
                      ? medalsCopy.earnedBadge
                      : medalsCopy.lockedBadge}
                  </Tag>
                  {medal.purchased ? (
                    <Tag tone="neutral">{medalsCopy.purchasedBadge}</Tag>
                  ) : null}
                </div>
                {medal.description ? (
                  <p className="mt-1 text-meta leading-5 text-ink-2">
                    {medal.description}
                  </p>
                ) : null}
                <p className="mt-1 text-caption tabular-nums text-ink-3">
                  {medal.purchased
                    ? medalsCopy.purchasedHint
                    : medalsCopy.required(formatCount(medal.min_growth))}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </>
    )
  }

  return (
    <Section title={medalsCopy.title} hint={medalsCopy.hint}>
      {body}
    </Section>
  )
}
