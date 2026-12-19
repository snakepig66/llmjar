/**
 * 买家控制台 · IP 直连开通条件与当前状态。
 *
 * 展示累计充值（分→元）、门槛、是否达标、功能开关，以及当前待审核/已通过的
 * 申请；未开启或未达标时明确提示并禁用提交（表单在下一个区块）。未达标时
 * 给出钱包充值入口。所有金额展示复用 formatCents（基于 lib/money）。
 */

import { Link } from '@tanstack/react-router'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import { Stat, Tag, type TagTone } from '@/ui'
import { Section } from '@/features/console/components/DataState'
import { Notice } from '@/features/console/components/form'

import { formatCents } from '../money'
import { directIPKindLabel, directIPStatusMeta } from '../labels'
import type { DirectIPApplication, DirectIPStatusOverview } from '../types'

const page = copy.pages.consoleDirectIp
const overview = page.overview
const shared = copy.pages.directIpCommon

interface EligibilityMeta {
  label: string
  tone: TagTone
  hint: string
}

function eligibilityMeta(status: DirectIPStatusOverview): EligibilityMeta {
  if (!status.config.enabled) {
    return {
      label: overview.eligibleDisabled,
      tone: 'neutral',
      hint: overview.eligibleHintDisabled,
    }
  }
  if (status.eligible) {
    return { label: overview.eligibleYes, tone: 'success', hint: overview.eligibleHintYes }
  }
  return { label: overview.eligibleNo, tone: 'warning', hint: overview.eligibleHintNo }
}

function CurrentApplication(props: {
  title: string
  application: DirectIPApplication | null
  emptyText: string
  hint: string
}) {
  const application = props.application
  return (
    <section className="glass-inset min-w-0 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-meta font-medium text-ink">{props.title}</h3>
        {application ? (
          <Tag tone={directIPStatusMeta(application.status).tone} dot>
            {directIPStatusMeta(application.status).label}
          </Tag>
        ) : null}
      </div>

      {application ? (
        <>
          <p className="mt-2 tabular-nums text-caption text-ink-3">
            {overview.applicationLabel(application.id)}
          </p>
          <p className="mt-1 break-all font-mono text-meta leading-5 text-ink">
            {application.address}
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-caption">
            <div className="min-w-0">
              <dt className="text-ink-3">{overview.kind}</dt>
              <dd className="mt-0.5 text-ink">{directIPKindLabel(application.kind)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-3">{overview.node}</dt>
              <dd className="mt-0.5 break-words text-ink">
                {application.node || shared.nodeNone}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-ink-3">{overview.submittedAt}</dt>
              <dd className="mt-0.5 tabular-nums text-ink">
                {formatDateTime(application.created_at)}
              </dd>
            </div>
            {application.status === 'approved' ? (
              <div className="min-w-0">
                <dt className="text-ink-3">{overview.reviewedAt}</dt>
                <dd className="mt-0.5 tabular-nums text-ink">
                  {formatDateTime(application.reviewed_at)}
                </dd>
              </div>
            ) : null}
          </dl>
          <p className="mt-3 text-meta leading-5 text-ink-3">{props.hint}</p>
        </>
      ) : (
        <p className="mt-3 text-meta leading-5 text-ink-3">{props.emptyText}</p>
      )}
    </section>
  )
}

export function DirectIPOverviewSection(props: { status: DirectIPStatusOverview }) {
  const status = props.status
  const config = status.config
  const eligibility = eligibilityMeta(status)
  const thresholdText =
    config.min_topup_cents === 0n ? overview.thresholdNone : formatCents(config.min_topup_cents)

  return (
    <Section title={overview.title} hint={overview.hint}>
      <div className="grid gap-4 sm:grid-cols-3">
        <section className="glass-inset p-4">
          <Stat
            label={overview.cumulative}
            value={formatCents(status.cumulative_topup_cents)}
            hint={overview.cumulativeHint}
          />
        </section>
        <section className="glass-inset p-4">
          <Stat label={overview.threshold} value={thresholdText} />
        </section>
        <section className="glass-inset p-4">
          <Stat
            label={overview.eligibility}
            value={<Tag tone={eligibility.tone} dot>{eligibility.label}</Tag>}
            hint={eligibility.hint}
          />
        </section>
      </div>

      {!config.enabled ? (
        <Notice tone="warning" title={overview.notEnabledTitle} className="mt-4">
          <p>{overview.notEnabledReason}</p>
        </Notice>
      ) : !status.eligible ? (
        <Notice tone="warning" title={overview.ineligibleTitle} className="mt-4">
          <p>
            {overview.ineligibleReason(
              formatCents(status.cumulative_topup_cents),
              formatCents(config.min_topup_cents),
            )}
          </p>
          <p className="mt-1">{overview.ineligibleNext}</p>
          <p className="mt-2">
            <Link
              to="/console/wallet"
              className="font-medium text-brand underline-offset-4 hover:underline"
            >
              {overview.walletAction}
            </Link>
          </p>
        </Notice>
      ) : null}

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <CurrentApplication
          title={overview.pending}
          application={status.pending}
          emptyText={overview.noPending}
          hint={overview.pendingHint}
        />
        <CurrentApplication
          title={overview.approved}
          application={status.approved}
          emptyText={overview.noApproved}
          hint={overview.approvedHint}
        />
      </div>

      <p className="mt-4 text-meta leading-5 text-ink-3">{overview.approvalNotice}</p>
    </Section>
  )
}
