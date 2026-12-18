import { copy } from '@/copy'
import { Button } from '@/ui'

import {
  formatPlanDuration,
  formatPlanPrice,
  formatPlanQuota,
  formatPlanReset,
  type SubscriptionPlan,
} from '../subscription'

const page = copy.pages.consoleWallet.subscription

export interface SubscriptionPlanCardProps {
  plan: SubscriptionPlan
  /** How many times this user already bought this plan. */
  purchaseCount: number
  onBuy: (plan: SubscriptionPlan) => void
}

/**
 * One available plan: price, quota, period, reset rule and purchase rules.
 * Only balance payment exists in the console, so "用余额购买" opens the
 * confirmation dialog; plans that forbid balance payment stay disabled.
 */
export function SubscriptionPlanCard(props: SubscriptionPlanCardProps) {
  const plan = props.plan
  const title = plan.title || page.planFallback(plan.id)
  const limit = Number(plan.max_purchase_per_user ?? 0)
  const reached = limit > 0 && props.purchaseCount >= limit
  const balanceAllowed = plan.allow_balance_pay !== false
  const overflowAllowed = plan.allow_wallet_overflow !== false

  return (
    <article className="flex h-full flex-col rounded-xl border border-line bg-surface/70 p-4">
      <div className="min-w-0">
        <h4 className="text-body font-semibold text-ink">{title}</h4>
        {plan.subtitle ? (
          <p className="mt-1 text-meta leading-5 text-ink-3">{plan.subtitle}</p>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span className="text-h2 font-semibold leading-none tracking-tight tabular-nums text-brand-ink">
          {formatPlanPrice(plan)}
        </span>
        <span className="text-meta text-ink-3">/ {formatPlanDuration(plan)}</span>
      </div>

      <ul className="mt-3 flex-1 space-y-1.5 border-t border-line pt-3">
        {[
          page.plan.quota(formatPlanQuota(plan.total_amount)),
          page.plan.duration(formatPlanDuration(plan)),
          page.plan.reset(formatPlanReset(plan)),
          plan.upgrade_group ? page.plan.upgradeGroup(plan.upgrade_group) : null,
          limit > 0 ? page.plan.purchaseLimit(limit, props.purchaseCount) : null,
          overflowAllowed ? page.plan.overflowAllowed : page.plan.overflowBlocked,
        ].map((line) =>
          line ? (
            <li key={line} className="flex gap-2 text-meta leading-5 text-ink-2">
              <span aria-hidden="true" className="text-brand">
                ·
              </span>
              <span>{line}</span>
            </li>
          ) : null,
        )}
        {balanceAllowed ? null : (
          <li className="flex gap-2 text-meta leading-5 text-warn-ink">
            <span aria-hidden="true" className="text-warn">
              ·
            </span>
            <span>{page.plan.balancePayBlocked}</span>
          </li>
        )}
      </ul>

      <div className="mt-4">
        {reached ? (
          <Button
            variant="secondary"
            className="w-full"
            disabled
            aria-label={`${page.plan.limitReached} ${title}`}
          >
            {page.plan.limitReached}
          </Button>
        ) : (
          <Button
            className="w-full"
            disabled={!balanceAllowed}
            title={balanceAllowed ? undefined : page.plan.balancePayBlocked}
            aria-label={page.plan.buyFor(title)}
            onClick={() => props.onBuy(plan)}
          >
            {page.plan.buy}
          </Button>
        )}
      </div>
    </article>
  )
}
