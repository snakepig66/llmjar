/**
 * 成长与权益 · 当前成长、等级与下一档进度。
 *
 * 数据来自 GET /api/user/growth。成长值、当前等级、下一档与进度完全按后端
 * 返回的 tier / next_tier / progress 展示：没有下一档且已入级时显示“已达最高
 * 等级”；没有等级时显示“未入级”，并提示达到下一档后自动匹配。页面明确说明
 * 成长值来源（成功充值每满 ¥1 计 1，单笔不足 ¥1 不计）与当前版本范围（不含
 * 免费模型窗口与荣誉勋章），不虚构权益。
 */

import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'

import { copy } from '@/copy'
import { formatCount } from '@/features/console/format'
import {
  ErrorBlock,
  Section,
  StatSkeleton,
} from '@/features/console/components/DataState'
import { buttonClasses, Notice, Stat, Tag } from '@/ui'

import { growthStatusQuery } from '../api'
import { growthErrorMessage } from '../errors'
import { growthTierName } from '../labels'

const page = copy.pages.consoleGrowth
const overview = page.overview

export function GrowthOverviewSection() {
  const statusQuery = useQuery(growthStatusQuery())
  const status = statusQuery.data

  let body
  if (statusQuery.isPending) {
    body = (
      <div className="grid gap-4 sm:grid-cols-3" aria-busy="true">
        <div className="glass-inset p-4">
          <StatSkeleton />
        </div>
        <div className="glass-inset p-4">
          <StatSkeleton />
        </div>
        <div className="glass-inset p-4">
          <StatSkeleton />
        </div>
      </div>
    )
  } else if (statusQuery.isError) {
    body = (
      <ErrorBlock
        error={statusQuery.error}
        message={growthErrorMessage(statusQuery.error)}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  } else if (status) {
    const tier = status.tier
    const nextTier = status.next_tier
    const progress = status.progress
    const currentName = tier ? growthTierName(tier) : overview.noTier
    const nextName = nextTier ? growthTierName(nextTier) : ''
    const remainingText = formatCount(progress.to_next)

    const tierHint = tier
      ? overview.tierHint(formatCount(tier.min_growth))
      : overview.noTierHint
    let nextValue: string = copy.common.none
    let nextStatHint: string = overview.noTierHint
    if (nextTier) {
      nextValue = nextName
      nextStatHint = overview.nextThreshold(formatCount(nextTier.min_growth))
    } else if (tier) {
      nextValue = overview.highest
      nextStatHint = overview.highestHint
    }

    let progressBody
    if (nextTier) {
      progressBody = (
        <div className="mt-5 rounded-lg border border-line bg-surface/60 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-meta font-medium text-ink">
              {overview.nextHint(nextName, remainingText)}
            </span>
            <span className="text-meta tabular-nums text-ink-3">
              {overview.progressCurrent(
                formatCount(progress.current),
                formatCount(progress.span),
              )}
              {' · '}
              {overview.progressPercent(progress.percent)}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={overview.progressAria(tier ? currentName : overview.noTier)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.percent}
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-bg-subtle"
          >
            <div
              className="h-full rounded-full bg-brand"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          {tier ? null : (
            <p className="mt-2 text-meta leading-5 text-ink-3">
              {overview.noTierProgressHint}
            </p>
          )}
        </div>
      )
    } else if (tier) {
      progressBody = (
        <div className="mt-5 rounded-lg border border-line bg-surface/60 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <Tag tone="brand" dot>
              {overview.highest}
            </Tag>
          </div>
        </div>
      )
    } else {
      progressBody = (
        <p className="mt-5 text-meta leading-5 text-ink-3">{overview.noTierHint}</p>
      )
    }

    body = (
      <>
        <div className="grid gap-4 sm:grid-cols-3">
          <section className="glass-inset p-4">
            <Stat
              label={overview.growth}
              value={formatCount(status.growth)}
              hint={overview.growthHint}
            />
          </section>
          <section className="glass-inset p-4">
            <Stat label={overview.tier} value={currentName} hint={tierHint} />
          </section>
          <section className="glass-inset p-4">
            <Stat label={overview.next} value={nextValue} hint={nextStatHint} />
          </section>
        </div>

        {progressBody}

        <p className="mt-3 text-meta leading-5 text-ink-3">{overview.walletHint}</p>

        <Notice tone="neutral" title={overview.sourceTitle} className="mt-5">
          <p>{overview.sourceNotice}</p>
        </Notice>
        <Notice tone="neutral" title={overview.scopeTitle} className="mt-3">
          <p>{overview.scopeNotice}</p>
        </Notice>
      </>
    )
  }

  return (
    <Section
      title={overview.section}
      hint={overview.hint}
      action={
        <Link
          to="/console/wallet"
          className={buttonClasses('secondary', 'sm')}
        >
          {overview.walletAction}
        </Link>
      }
    >
      {body}
    </Section>
  )
}
