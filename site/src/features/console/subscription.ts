/**
 * Subscription plans and the signed-in user's own subscriptions.
 *
 * Backend contract (controller/subscription.go, model/subscription.go):
 *  - GET  /subscription/plans           -> [{ plan: SubscriptionPlan }]
 *  - GET  /subscription/self            -> { billing_preference, subscriptions, all_subscriptions }
 *  - POST /subscription/balance/pay     -> { plan_id } charged from the wallet quota
 *  - PUT  /subscription/self/preference -> { billing_preference }
 *
 * External payment endpoints live in subscription-payment.ts and api.ts:
 *  - POST /subscription/epay/pay         -> { plan_id, payment_method }
 *  - POST /subscription/stripe/pay       -> { plan_id }
 *  - POST /subscription/creem/pay        -> { plan_id }
 *  - POST /subscription/waffo-pancake/pay -> { plan_id }
 *
 * A plan's `total_amount` is quota units and the site treats 1 quota as 1
 * micro-yuan (QUOTA_PER_UNIT=1000000), so both quota and the CNY price are
 * rendered through formatYuan. `price_amount` itself is a decimal yuan value,
 * converted to micro-yuan before formatting.
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { ApiError, api } from '@/lib/api'
import { formatYuan } from '@/lib/money'
import type { TagTone } from '@/ui'

const page = copy.pages.consoleWallet.subscription

const MICRO_PER_YUAN = 1_000_000

const PREFERENCES = [
  'subscription_first',
  'wallet_first',
  'subscription_only',
  'wallet_only',
] as const

export type BillingPreference = (typeof PREFERENCES)[number]
export const BILLING_PREFERENCES: readonly BillingPreference[] = PREFERENCES

export interface SubscriptionPlan {
  id: number
  title: string
  subtitle?: string
  price_amount: number
  currency?: string
  duration_unit?: string
  duration_value?: number
  custom_seconds?: number
  enabled?: boolean
  sort_order?: number
  allow_balance_pay?: boolean
  allow_wallet_overflow?: boolean
  max_purchase_per_user?: number
  upgrade_group?: string
  downgrade_group?: string
  total_amount?: number
  quota_reset_period?: string
  quota_reset_custom_seconds?: number
  /** Gateway product references configured per plan by the operator. */
  stripe_price_id?: string
  creem_product_id?: string
  waffo_pancake_product_id?: string
}

export interface UserSubscription {
  id: number
  plan_id: number
  amount_total?: number
  amount_used?: number
  start_time?: number
  end_time?: number
  status?: string
  source?: string
  next_reset_time?: number
  last_reset_time?: number
  upgrade_group?: string
  downgrade_group?: string
  allow_wallet_overflow?: boolean
}

export interface SubscriptionPlanRecord {
  plan: SubscriptionPlan
}

export interface UserSubscriptionRecord {
  subscription: UserSubscription
}

export interface SubscriptionSelf {
  billing_preference: BillingPreference
  subscriptions: UserSubscriptionRecord[]
  all_subscriptions: UserSubscriptionRecord[]
}

export interface SubscriptionQuotaView {
  unlimited: boolean
  totalText: string | null
  usedText: string | null
  remainingText: string
  /** 0–100 usage percentage, or null when the plan is unlimited. */
  percent: number | null
}

export function normalizeBillingPreference(value: unknown): BillingPreference {
  if (typeof value === 'string' && (PREFERENCES as readonly string[]).includes(value)) {
    return value as BillingPreference
  }
  return 'subscription_first'
}

function asNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'string' && !/^-?\d+(\.\d+)?$/.test(value.trim())) return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

/** Seconds → "3 天" / "2 小时" / "30 分钟" / "45 秒". */
function formatSeconds(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  if (seconds >= 86_400) return `${Math.floor(seconds / 86_400)} ${page.units.day}`
  if (seconds >= 3_600) return `${Math.floor(seconds / 3_600)} ${page.units.hour}`
  if (seconds >= 60) return `${Math.floor(seconds / 60)} ${page.units.minute}`
  return `${Math.floor(seconds)} ${page.units.second}`
}

/** Plan price in CNY as displayed: price_amount is yuan, formatYuan wants micro-yuan. */
export function formatPlanPrice(plan: SubscriptionPlan): string {
  const price = asNumber(plan.price_amount)
  if (price === null || price < 0) return copy.pages.consoleShared.none
  return formatYuan(Math.round(price * MICRO_PER_YUAN), 2)
}

/** Plan quota: 0 means unlimited. */
export function formatPlanQuota(totalAmount: number | undefined): string {
  const total = asNumber(totalAmount)
  if (total === null || total <= 0) return page.unlimitedQuota
  return formatYuan(Math.round(total))
}

/** Validity period from duration_unit/duration_value (or custom_seconds). */
export function formatPlanDuration(plan: SubscriptionPlan): string {
  const unit = plan.duration_unit ?? 'month'
  if (unit === 'custom') {
    const custom = formatSeconds(asNumber(plan.custom_seconds) ?? 0)
    return custom ?? copy.pages.consoleShared.none
  }
  const labels: Record<string, string> = {
    year: page.units.year,
    month: page.units.month,
    day: page.units.day,
    hour: page.units.hour,
  }
  const label = labels[unit]
  const value = asNumber(plan.duration_value)
  if (!label || value === null || value <= 0) return copy.pages.consoleShared.none
  return `${value} ${label}`
}

/** Quota reset period from quota_reset_period (or quota_reset_custom_seconds). */
export function formatPlanReset(plan: SubscriptionPlan): string {
  switch (plan.quota_reset_period) {
    case 'daily':
      return page.resetPeriods.daily
    case 'weekly':
      return page.resetPeriods.weekly
    case 'monthly':
      return page.resetPeriods.monthly
    case 'custom': {
      const custom = formatSeconds(asNumber(plan.quota_reset_custom_seconds) ?? 0)
      return custom ? page.resetPeriods.every(custom) : page.resetPeriods.never
    }
    default:
      return page.resetPeriods.never
  }
}

/** Remaining / used / total quota of one user subscription. */
export function subscriptionQuota(subscription: UserSubscription): SubscriptionQuotaView {
  const total = asNumber(subscription.amount_total)
  if (total === null || total <= 0) {
    return {
      unlimited: true,
      totalText: null,
      usedText: null,
      remainingText: page.unlimitedQuota,
      percent: null,
    }
  }
  const used = Math.max(0, Math.min(asNumber(subscription.amount_used) ?? 0, total))
  const remaining = Math.max(0, total - used)
  return {
    unlimited: false,
    totalText: formatYuan(Math.round(total)),
    usedText: formatYuan(Math.round(used)),
    remainingText: formatYuan(Math.round(remaining)),
    percent: Math.min(100, Math.max(0, Math.round((used / total) * 100))),
  }
}

export function subscriptionStatus(
  subscription: UserSubscription,
  nowSeconds: number = Date.now() / 1000,
): { label: string; tone: TagTone } {
  if (subscription.status === 'cancelled') {
    return { label: page.status.cancelled, tone: 'neutral' }
  }
  const end = asNumber(subscription.end_time)
  if (end !== null && end > 0 && end <= nowSeconds) {
    return { label: page.status.expired, tone: 'neutral' }
  }
  if (subscription.status === 'active') {
    return { label: page.status.active, tone: 'success' }
  }
  return { label: page.status.unknown, tone: 'neutral' }
}

/**
 * The balance-purchase endpoint reports business failures as English
 * `common.NewMessage` keys (`message_key`) instead of stable `code`s, so map
 * the known ones to Chinese and fall back to the localized ApiError message.
 */
const KNOWN_SUBSCRIPTION_ERRORS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /payment, redemption, subscription, and invitation/i,
    page.errors.complianceDisabled,
  ],
  [/insufficient balance/i, page.errors.insufficientBalance],
  [/does not allow balance redemption/i, page.errors.balanceNotAllowed],
  [/purchase limit/i, page.errors.purchaseLimit],
  [/subscription plan is not enabled/i, page.errors.planDisabled],
  [/quota unit is misconfigured/i, page.errors.quotaMisconfigured],
  [/invalid parameters/i, page.errors.invalidParameters],
  [/payment method does not exist|unsupported payment/i, page.errors.paymentMethodUnsupported],
  [/plan amount is too low|payment amount is too low/i, page.errors.amountTooLow],
  [
    /is not configured|not configured by administrator|webhook is not configured|key is invalid|callback url configuration error/i,
    page.errors.gatewayUnavailable,
  ],
  [/failed to start payment|failed to create order|read query error/i, page.errors.gatewayFailed],
]

export function subscriptionErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback
  const messageKey = error.details?.message_key
  const candidates = [
    messageKey,
    error.message,
    error.details?.message,
    error.details?.data,
  ].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
  for (const [pattern, text] of KNOWN_SUBSCRIPTION_ERRORS) {
    if (candidates.some((value) => pattern.test(value))) return text
  }
  // A stable code is already localized by lib/api.ts; an uncoded English
  // backend message would be worse than the caller's Chinese fallback.
  if (error.code) return error.message || fallback
  return fallback
}

async function fetchSubscriptionPlans(): Promise<SubscriptionPlanRecord[]> {
  const rows = await api.get<SubscriptionPlanRecord[]>('/subscription/plans')
  if (!Array.isArray(rows)) return []
  return rows.filter((row): row is SubscriptionPlanRecord => Boolean(row?.plan))
}

export async function fetchSubscriptionSelf(): Promise<SubscriptionSelf> {
  const raw = await api.get<Partial<SubscriptionSelf> | null>('/subscription/self')
  const toRecords = (rows: unknown): UserSubscriptionRecord[] =>
    Array.isArray(rows)
      ? rows.filter((row): row is UserSubscriptionRecord => Boolean(row?.subscription))
      : []
  return {
    billing_preference: normalizeBillingPreference(raw?.billing_preference),
    subscriptions: toRecords(raw?.subscriptions),
    all_subscriptions: toRecords(raw?.all_subscriptions),
  }
}

export const subscriptionPlansQuery = () =>
  queryOptions({
    queryKey: ['console', 'subscription', 'plans'],
    queryFn: fetchSubscriptionPlans,
    staleTime: 30_000,
  })

export const subscriptionSelfQuery = () =>
  queryOptions({
    queryKey: ['console', 'subscription', 'self'],
    queryFn: fetchSubscriptionSelf,
    staleTime: 15_000,
  })

export async function purchaseSubscriptionWithBalance(planId: number): Promise<void> {
  await api.post<unknown>('/subscription/balance/pay', { plan_id: planId })
}

export async function updateBillingPreference(
  preference: BillingPreference,
): Promise<BillingPreference> {
  const result = await api.put<{ billing_preference?: string } | null>(
    '/subscription/self/preference',
    { billing_preference: preference },
  )
  return normalizeBillingPreference(result?.billing_preference ?? preference)
}
