import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import { Select, Tag } from '@/ui'

import {
  BILLING_PREFERENCES,
  subscriptionQuota,
  subscriptionStatus,
  type BillingPreference,
  type SubscriptionPlan,
  type UserSubscriptionRecord,
} from '../subscription'

const page = copy.pages.consoleWallet.subscription

export interface SubscriptionOverviewProps {
  subscriptions: UserSubscriptionRecord[]
  activeCount: number
  planById: Map<number, SubscriptionPlan>
  preference: BillingPreference
  savingPreference: boolean
  onPreferenceChange: (next: string) => void
}

/**
 * The user's own subscriptions (active first, ended ones shown too) plus the
 * billing preference selector. Remaining quota and expiry come from the
 * UserSubscription fields returned by GET /subscription/self.
 */
export function SubscriptionOverview(props: SubscriptionOverviewProps) {
  const preferenceHint =
    props.activeCount === 0 &&
    (props.preference === 'subscription_first' ||
      props.preference === 'subscription_only')
      ? page.preference.noActive(page.preference.options[props.preference])
      : page.preference.hints[props.preference]

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-body font-semibold text-ink">{page.currentTitle}</h3>
        <span className="text-meta text-ink-3">
          {page.activeCount(props.activeCount)}
        </span>
      </div>

      {props.subscriptions.length === 0 ? (
        <div className="mt-2 space-y-1">
          <p className="text-meta leading-6 text-ink-2">{page.noSubscriptions}</p>
          <p className="text-meta leading-6 text-ink-3">{page.noSubscriptionsHint}</p>
        </div>
      ) : (
        <ul className="mt-3 space-y-3">
          {props.subscriptions.map((record) => (
            <SubscriptionRow
              key={record.subscription.id}
              record={record}
              plan={props.planById.get(record.subscription.plan_id)}
            />
          ))}
        </ul>
      )}

      <div className="mt-5 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="text-body font-medium text-ink">{page.preference.label}</p>
          <p className="mt-1 text-meta leading-5 text-ink-3">
            {page.preference.hint}
          </p>
        </div>
        <div className="flex w-full shrink-0 flex-col gap-1.5 sm:w-64">
          <Select
            aria-label={page.preference.label}
            options={BILLING_PREFERENCES.map((value) => ({
              value,
              label: page.preference.options[value],
            }))}
            value={props.preference}
            disabled={props.savingPreference}
            onChange={(event) => props.onPreferenceChange(event.target.value)}
          />
          <p className="text-meta leading-5 text-ink-3">{preferenceHint}</p>
        </div>
      </div>
    </>
  )
}

function SubscriptionRow(props: {
  record: UserSubscriptionRecord
  plan?: SubscriptionPlan
}) {
  const subscription = props.record.subscription
  const status = subscriptionStatus(subscription)
  const quota = subscriptionQuota(subscription)
  const title = props.plan?.title || page.planFallback(subscription.plan_id)
  const active = status.label === page.status.active
  const nextReset = Number(subscription.next_reset_time ?? 0)
  const timeLine = active
    ? page.expiresAt(formatDateTime(subscription.end_time ?? 0))
    : page.endedAt(formatDateTime(subscription.end_time ?? 0))

  return (
    <li className="rounded-lg border border-line bg-surface/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-body font-medium text-ink">{title}</span>
          <Tag tone={status.tone} dot>
            {status.label}
          </Tag>
        </div>
        <span className="text-meta tabular-nums text-ink-3">{timeLine}</span>
      </div>

      <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-body font-semibold tabular-nums text-ink">
          {quota.unlimited
            ? page.unlimitedQuota
            : page.remainingQuota(quota.remainingText)}
        </span>
        {quota.totalText && quota.usedText ? (
          <span className="text-meta tabular-nums text-ink-3">
            {page.quotaUsage(quota.usedText, quota.totalText)}
          </span>
        ) : null}
        {active && nextReset > 0 ? (
          <span className="text-meta tabular-nums text-ink-3">
            {page.nextReset(formatDateTime(nextReset))}
          </span>
        ) : null}
      </div>

      {active && quota.percent !== null ? (
        <div
          role="progressbar"
          aria-label={page.quotaProgress(title)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={quota.percent}
          className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-bg-subtle"
        >
          <div
            className="h-full rounded-full bg-brand"
            style={{ width: `${quota.percent}%` }}
          />
        </div>
      ) : null}

      {subscription.allow_wallet_overflow === false ? (
        <p className="mt-2 text-meta leading-5 text-ink-3">
          {page.plan.overflowBlocked}
        </p>
      ) : null}
    </li>
  )
}
