import type { ReactNode } from 'react'

import { copy } from '@/copy'
import { Button } from '@/ui'

import {
  formatPlanDuration,
  formatPlanPrice,
  formatPlanQuota,
  formatPlanReset,
  type SubscriptionPlan,
} from '../subscription'
import {
  hasExternalSubscriptionMethods,
  type SubscriptionPaymentMethod,
} from '../subscription-payment'

const page = copy.pages.consoleWallet.subscription

export interface SubscriptionPlanCardProps {
  plan: SubscriptionPlan
  /** How many times this user already bought this plan. */
  purchaseCount: number
  /** Payment options currently usable for this plan (balance and/or gateways). */
  paymentMethods: SubscriptionPaymentMethod[]
  onBuy: (plan: SubscriptionPlan) => void
}

/**
 * One available plan: price, quota, period, reset rule and purchase rules.
 * The button opens the purchase dialog; plans that allow neither balance nor a
 * configured online gateway stay disabled.
 */
export function SubscriptionPlanCard(props: SubscriptionPlanCardProps) {
  const plan = props.plan
  const title = plan.title || page.planFallback(plan.id)
  const limit = Number(plan.max_purchase_per_user ?? 0)
  const reached = limit > 0 && props.purchaseCount >= limit
  const balanceAllowed = plan.allow_balance_pay !== false
  const overflowAllowed = plan.allow_wallet_overflow !== false
  const externalMethods = props.paymentMethods.filter(
    (method) => method.kind !== 'balance',
  )
  const hasExternal = hasExternalSubscriptionMethods(props.paymentMethods)
  const canBuy = balanceAllowed || hasExternal
  let action: ReactNode
  if (reached) {
    action = (
      <Button
        variant="secondary"
        className="w-full"
        disabled
        aria-label={`${page.plan.limitReached} ${title}`}
      >
        {page.plan.limitReached}
      </Button>
    )
  } else if (canBuy) {
    action = (
      <Button
        className="w-full"
        aria-label={hasExternal ? page.plan.purchaseFor(title) : page.plan.buyFor(title)}
        onClick={() => props.onBuy(plan)}
      >
        {hasExternal ? page.plan.purchase : page.plan.buy}
      </Button>
    )
  } else {
    action = (
      <Button
        className="w-full"
        disabled
        title={page.plan.balancePayBlocked}
        aria-label={page.plan.buyFor(title)}
      >
        {page.plan.buy}
      </Button>
    )
  }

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
          hasExternal
            ? page.plan.onlinePayments(
                externalMethods.map((method) => method.label).join(' / '),
              )
            : null,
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

      <div className="mt-4">{action}</div>
    </article>
  )
}
