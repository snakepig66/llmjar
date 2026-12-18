/**
 * External payment methods and return tracking for subscription plans.
 *
 * Availability is derived from GET /user/topup/info plus the plan's own gateway
 * product references, because the subscription endpoints validate both:
 *  - epay:   enable_online_topup + a pay_methods entry whose type is an epay
 *            gateway (stripe/alipay_direct/waffo/waffo_pancake have dedicated
 *            top-up flows and no subscription endpoint);
 *  - Stripe: enable_stripe_topup + plan.stripe_price_id;
 *  - Creem:  enable_creem_topup + plan.creem_product_id;
 *  - Waffo Pancake: enable_waffo_pancake_topup + plan.waffo_pancake_product_id.
 *
 * Balance payment stays available whenever the plan allows it. External
 * purchases remember a pending marker so the wallet's return watcher can poll
 * either the subscription order (through the top-up row written on completion)
 * or /subscription/self (Stripe returns no order number).
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import {
  requestSubscriptionCreemPay,
  requestSubscriptionEpayPay,
  requestSubscriptionStripePay,
  requestSubscriptionWaffoPancakePay,
} from './api'
import { subscriptionErrorMessage, type SubscriptionPlan, type SubscriptionSelf } from './subscription'
import { isSafeRedirectUrl } from './topup'
import type { TopupInfo } from './types'

const page = copy.pages.consoleWallet.subscription

export const BALANCE_PAYMENT_ID = 'balance'
export const LAST_SUBSCRIPTION_STORAGE_KEY = 'mp:last-subscription'

export type SubscriptionPaymentProvider = 'epay' | 'stripe' | 'creem' | 'waffo_pancake'
export type SubscriptionPaymentKind = 'balance' | SubscriptionPaymentProvider

const PAYMENT_PROVIDERS: readonly SubscriptionPaymentProvider[] = [
  'epay',
  'stripe',
  'creem',
  'waffo_pancake',
]

/** pay_methods entries that have their own top-up endpoint, not epay. */
const DEDICATED_TOPUP_TYPES = new Set([
  'stripe',
  'alipay_direct',
  'waffo',
  'waffo_pancake',
  'creem',
])

export interface SubscriptionPaymentMethod {
  id: string
  kind: SubscriptionPaymentKind
  label: string
  /** Gateway type sent to /subscription/epay/pay; only set for kind 'epay'. */
  gatewayType?: string
}

export type SubscriptionPaymentAction =
  | {
      kind: 'redirect'
      provider: 'stripe' | 'creem' | 'waffo_pancake'
      url: string
      tradeNo?: string
    }
  | {
      kind: 'form'
      provider: 'epay'
      url: string
      params: Record<string, string>
      tradeNo?: string
    }

export interface PendingSubscription {
  provider: SubscriptionPaymentProvider
  trade_no?: string
  plan_id: number
  baseline_ids: number[]
  at: number
}

export interface PendingSubscriptionInput {
  provider: SubscriptionPaymentProvider
  tradeNo?: string
  planId: number
  baselineIds: number[]
}

function hasConfiguredId(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function isPaymentProvider(value: unknown): value is SubscriptionPaymentProvider {
  return (
    typeof value === 'string' &&
    (PAYMENT_PROVIDERS as readonly string[]).includes(value)
  )
}

/**
 * Every payment option for one plan, in display order: balance first, then the
 * epay gateways from pay_methods, then Stripe, Creem and Waffo Pancake. A
 * gateway the plan has no product reference for is omitted because the backend
 * rejects it with "not configured for this plan".
 */
export function buildSubscriptionMethods(
  plan: SubscriptionPlan | null,
  info: TopupInfo | undefined,
): SubscriptionPaymentMethod[] {
  if (!plan) return []
  const methods: SubscriptionPaymentMethod[] = []
  if (plan.allow_balance_pay !== false) {
    methods.push({ id: BALANCE_PAYMENT_ID, kind: 'balance', label: page.payment.balance })
  }
  if (!info) return methods

  if (info.enable_online_topup) {
    const seen = new Set<string>()
    for (const item of info.pay_methods ?? []) {
      if (!item || typeof item.type !== 'string') continue
      const gatewayType = item.type.trim()
      if (!gatewayType || DEDICATED_TOPUP_TYPES.has(gatewayType) || seen.has(gatewayType)) {
        continue
      }
      seen.add(gatewayType)
      methods.push({
        id: `epay:${gatewayType}`,
        kind: 'epay',
        label: item.name?.trim() || gatewayType,
        gatewayType,
      })
    }
  }
  if (info.enable_stripe_topup && hasConfiguredId(plan.stripe_price_id)) {
    methods.push({ id: 'stripe', kind: 'stripe', label: page.payment.stripe })
  }
  if (info.enable_creem_topup && hasConfiguredId(plan.creem_product_id)) {
    methods.push({ id: 'creem', kind: 'creem', label: page.payment.creem })
  }
  if (info.enable_waffo_pancake_topup && hasConfiguredId(plan.waffo_pancake_product_id)) {
    methods.push({
      id: 'waffo_pancake',
      kind: 'waffo_pancake',
      label: page.payment.waffoPancake,
    })
  }
  return methods
}

export function hasExternalSubscriptionMethods(
  methods: SubscriptionPaymentMethod[],
): boolean {
  return methods.some((method) => method.kind !== 'balance')
}

/** Subscription ids already present before paying, used to detect a new one. */
export function baselineSubscriptionIds(self: SubscriptionSelf | undefined): number[] {
  if (!self) return []
  const ids = new Set<number>()
  for (const record of [...self.all_subscriptions, ...self.subscriptions]) {
    const id = Number(record.subscription.id)
    if (Number.isFinite(id) && id > 0) ids.add(id)
  }
  return [...ids]
}

export function rememberPendingSubscription(input: PendingSubscriptionInput): void {
  try {
    const value: PendingSubscription = {
      provider: input.provider,
      trade_no: input.tradeNo?.trim() || undefined,
      plan_id: input.planId,
      baseline_ids: input.baselineIds,
      at: Date.now(),
    }
    sessionStorage.setItem(LAST_SUBSCRIPTION_STORAGE_KEY, JSON.stringify(value))
  } catch {
    // Storage can be unavailable (private mode); the callback still settles.
  }
}

export function readPendingSubscription(): PendingSubscription | null {
  try {
    const raw = sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingSubscription> | null
    if (!parsed || typeof parsed !== 'object') return null
    if (!isPaymentProvider(parsed.provider)) return null
    if (
      typeof parsed.plan_id !== 'number' ||
      !Number.isFinite(parsed.plan_id) ||
      parsed.plan_id <= 0
    ) {
      return null
    }
    const baselineIds = Array.isArray(parsed.baseline_ids)
      ? parsed.baseline_ids.filter(
          (id): id is number => typeof id === 'number' && Number.isFinite(id),
        )
      : []
    return {
      provider: parsed.provider,
      trade_no:
        typeof parsed.trade_no === 'string' && parsed.trade_no.trim()
          ? parsed.trade_no.trim()
          : undefined,
      plan_id: parsed.plan_id,
      baseline_ids: baselineIds,
      at: typeof parsed.at === 'number' ? parsed.at : 0,
    }
  } catch {
    // A corrupt entry is equivalent to a missing one.
    return null
  }
}

export function clearPendingSubscription(): void {
  try {
    sessionStorage.removeItem(LAST_SUBSCRIPTION_STORAGE_KEY)
  } catch {
    // Storage can be unavailable (private mode); nothing to clear.
  }
}

/**
 * Whether a paid subscription the user did not have before is now active.
 * Stripe returns no order number, so the return watcher polls /subscription/self
 * and looks for a new active record for the purchased plan.
 */
export function subscriptionActivated(
  self: SubscriptionSelf,
  pending: PendingSubscription,
  nowSeconds: number = Date.now() / 1000,
): boolean {
  const baseline = new Set(pending.baseline_ids)
  const records = [...self.all_subscriptions, ...self.subscriptions]
  return records.some(({ subscription }) => {
    if (baseline.has(subscription.id) || subscription.plan_id !== pending.plan_id) {
      return false
    }
    const end = Number(subscription.end_time ?? 0)
    return subscription.status === 'active' && (end <= 0 || end > nowSeconds)
  })
}

function requireRedirectUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(page.errors.missingPaymentUrl)
  }
  if (!isSafeRedirectUrl(raw)) {
    throw new Error(page.errors.invalidRedirect)
  }
  return raw
}

/**
 * Create the gateway payment for one plan and describe how to leave the page.
 * Redirect URLs are validated as http(s); validation failures throw an Error
 * carrying the localized copy, while backend failures stay ApiError so callers
 * can map them through subscriptionPaymentErrorMessage.
 */
export async function prepareSubscriptionPayment(
  method: SubscriptionPaymentMethod,
  plan: SubscriptionPlan,
): Promise<SubscriptionPaymentAction> {
  switch (method.kind) {
    case 'stripe': {
      const payment = await requestSubscriptionStripePay(plan.id)
      return {
        kind: 'redirect',
        provider: 'stripe',
        url: requireRedirectUrl(payment?.pay_link),
      }
    }
    case 'creem': {
      const payment = await requestSubscriptionCreemPay(plan.id)
      return {
        kind: 'redirect',
        provider: 'creem',
        url: requireRedirectUrl(payment?.checkout_url),
        tradeNo: payment?.order_id?.trim() || undefined,
      }
    }
    case 'waffo_pancake': {
      const payment = await requestSubscriptionWaffoPancakePay(plan.id)
      return {
        kind: 'redirect',
        provider: 'waffo_pancake',
        url: requireRedirectUrl(payment?.checkout_url),
        tradeNo: payment?.order_id?.trim() || undefined,
      }
    }
    case 'epay': {
      const gatewayType = method.gatewayType?.trim()
      if (!gatewayType) throw new Error(page.errors.paymentMethodUnsupported)
      const payment = await requestSubscriptionEpayPay(plan.id, gatewayType)
      if (typeof payment?.url !== 'string' || !payment.url.trim() || !payment.data) {
        throw new Error(page.errors.missingPaymentUrl)
      }
      const tradeNo =
        payment.data.out_trade_no?.trim() || payment.trade_no?.trim() || undefined
      return {
        kind: 'form',
        provider: 'epay',
        url: payment.url.trim(),
        params: payment.data,
        tradeNo,
      }
    }
    default:
      throw new Error(page.errors.paymentMethodUnsupported)
  }
}

export function subscriptionPaymentErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return subscriptionErrorMessage(error, fallback)
  if (error instanceof Error && error.message) return error.message
  return fallback
}
