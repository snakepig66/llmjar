/**
 * 成长与权益 · 等级阶梯。
 *
 * 数据来自 GET /api/growth/tiers；按 level 升序展示全部档位（level / name /
 * min_growth / benefits），当前等级高亮并标注，下一档同时标注。权益说明为空
 * 时显示“运营暂未配置权益说明”，不虚构权益。
 */

import { useQuery } from '@tanstack/react-query'

import { copy } from '@/copy'
import { cn } from '@/lib/cn'
import { formatCount } from '@/features/console/format'
import {
  ErrorBlock,
  Section,
  Skeleton,
} from '@/features/console/components/DataState'
import { Empty, Tag } from '@/ui'

import { growthStatusQuery, growthTiersQuery } from '../api'
import { growthErrorMessage } from '../errors'
import { growthTierTitle } from '../labels'

const page = copy.pages.consoleGrowth
const overview = page.overview

export function GrowthLadderSection() {
  const tiersQuery = useQuery(growthTiersQuery())
  const statusQuery = useQuery(growthStatusQuery())
  const currentLevel = statusQuery.data?.tier?.level ?? null
  const nextLevel = statusQuery.data?.next_tier?.level ?? null
  const tiers = tiersQuery.data

  let body
  if (tiersQuery.isPending) {
    body = (
      <div className="space-y-2.5" aria-busy="true">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  } else if (tiersQuery.isError) {
    body = (
      <ErrorBlock
        error={tiersQuery.error}
        message={growthErrorMessage(tiersQuery.error)}
        onRetry={() => void tiersQuery.refetch()}
      />
    )
  } else if (!tiers || tiers.length === 0) {
    body = (
      <Empty
        title={overview.emptyLadderTitle}
        reason={overview.emptyLadderReason}
        next={overview.emptyLadderNext}
      />
    )
  } else {
    const sorted = [...tiers].sort((left, right) => left.level - right.level)
    body = (
      <ol className="space-y-2.5">
        {sorted.map((tier) => {
          const title = growthTierTitle(tier)
          const isCurrent = currentLevel !== null && tier.level === currentLevel
          const isNext =
            !isCurrent && nextLevel !== null && tier.level === nextLevel
          return (
            <li
              key={tier.level}
              className={cn(
                'rounded-lg border p-4',
                isCurrent
                  ? 'border-brand/40 bg-brand-soft/40'
                  : 'border-line bg-surface/60',
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="inline-flex h-6 items-center rounded-md bg-surface px-2 font-mono text-caption font-semibold text-ink ring-1 ring-line">
                    {title.badge}
                  </span>
                  {title.name ? (
                    <span className="break-words text-body font-medium text-ink">
                      {title.name}
                    </span>
                  ) : null}
                  {isCurrent ? (
                    <Tag tone="brand" dot>
                      {overview.currentBadge}
                    </Tag>
                  ) : null}
                  {isNext ? <Tag tone="neutral">{overview.nextBadge}</Tag> : null}
                </div>
                <span className="shrink-0 text-meta tabular-nums text-ink-3">
                  {overview.minLabel(formatCount(tier.min_growth))}
                </span>
              </div>
              <div className="mt-2.5">
                <p className="text-caption text-ink-3">{overview.benefitsLabel}</p>
                {tier.benefits.trim() ? (
                  <p className="mt-1 whitespace-pre-wrap break-words text-meta leading-6 text-ink-2">
                    {tier.benefits}
                  </p>
                ) : (
                  <p className="mt-1 text-meta leading-6 text-ink-3">
                    {overview.benefitsEmpty}
                  </p>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    )
  }

  return (
    <Section title={overview.ladder} hint={overview.ladderHint}>
      {body}
    </Section>
  )
}
