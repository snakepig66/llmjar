/**
 * 运营后台订阅套餐表单：状态、初值、前端校验与请求体构造。
 *
 * 纯函数，不依赖 DOM；页面抽屉与单测共用同一套校验。
 * 字段换算：价格按元（0–9999，最多 6 位小数）；额度按元输入，提交时按
 * 1 元 = 1,000,000 额度（生产 QUOTA_PER_UNIT）换算回 total_amount。
 */

import { copy } from '@/copy'
import { microToYuanInput, parseYuanToMicro } from '@/features/console/format'

import {
  SUBSCRIPTION_DURATION_UNITS,
  SUBSCRIPTION_RESET_PERIODS,
  type AdminSubscriptionPlan,
  type AdminSubscriptionPlanInput,
  type SubscriptionDurationUnit,
  type SubscriptionResetPeriod,
} from './subscriptions-api'

const messages = copy.pages.adminSubscriptions.errors
const UNIT_RE = /^\d{1,4}(?:\.\d{1,6})?$/
const NON_NEG_INT_RE = /^\d+$/
const INT_RE = /^-?\d+$/

export interface SubscriptionPlanForm {
  title: string
  subtitle: string
  price: string
  quota: string
  duration_unit: SubscriptionDurationUnit
  duration_value: string
  custom_seconds: string
  quota_reset_period: SubscriptionResetPeriod
  quota_reset_custom_seconds: string
  max_purchase_per_user: string
  sort_order: string
  allow_balance_pay: boolean
  allow_wallet_overflow: boolean
  enabled: boolean
  upgrade_group: string
  downgrade_group: string
  stripe_price_id: string
  creem_product_id: string
  waffo_pancake_product_id: string
}

export type SubscriptionPlanFormErrors = Partial<Record<keyof SubscriptionPlanForm, string>>

export type SubscriptionPlanValidation =
  | { ok: true; input: AdminSubscriptionPlanInput }
  | { ok: false; errors: SubscriptionPlanFormErrors }

export const emptySubscriptionPlanForm: SubscriptionPlanForm = {
  title: '',
  subtitle: '',
  price: '',
  quota: '0',
  duration_unit: 'month',
  duration_value: '1',
  custom_seconds: '',
  quota_reset_period: 'never',
  quota_reset_custom_seconds: '',
  max_purchase_per_user: '0',
  sort_order: '0',
  allow_balance_pay: true,
  allow_wallet_overflow: true,
  enabled: true,
  upgrade_group: '',
  downgrade_group: '',
  stripe_price_id: '',
  creem_product_id: '',
  waffo_pancake_product_id: '',
}

export function isDurationUnit(value: string): value is SubscriptionDurationUnit {
  return (SUBSCRIPTION_DURATION_UNITS as readonly string[]).includes(value)
}

export function isResetPeriod(value: string): value is SubscriptionResetPeriod {
  return (SUBSCRIPTION_RESET_PERIODS as readonly string[]).includes(value)
}

/** Price string in yuan: 0–9999, at most 6 decimals. */
export function parsePlanPrice(raw: string): number | null {
  const text = raw.trim()
  if (!UNIT_RE.test(text)) return null
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > 9999) return null
  return value
}

/** Quota entered in yuan -> quota units (micro-yuan); blank means unlimited. */
export function parsePlanQuotaYuan(raw: string): number | null {
  const text = raw.trim()
  if (!text) return 0
  return parseYuanToMicro(text)
}

function parseNonNegativeInteger(raw: string): number | null {
  const text = raw.trim()
  if (!text) return 0
  if (!NON_NEG_INT_RE.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

function parsePositiveInteger(raw: string): number | null {
  const value = parseNonNegativeInteger(raw)
  return value !== null && value > 0 ? value : null
}

function parseInteger(raw: string): number | null {
  const text = raw.trim()
  if (!text) return 0
  if (!INT_RE.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

/** Backend plan record -> editable form state. */
export function subscriptionPlanToForm(plan: AdminSubscriptionPlan): SubscriptionPlanForm {
  const durationUnit =
    plan.duration_unit && isDurationUnit(plan.duration_unit) ? plan.duration_unit : 'month'
  const resetPeriod =
    plan.quota_reset_period && isResetPeriod(plan.quota_reset_period)
      ? plan.quota_reset_period
      : 'never'
  const quota = Number(plan.total_amount ?? 0)
  const durationValue =
    plan.duration_value && plan.duration_value > 0 ? String(plan.duration_value) : '1'
  return {
    title: plan.title ?? '',
    subtitle: plan.subtitle ?? '',
    price: plan.price_amount == null ? '' : String(plan.price_amount),
    quota: microToYuanInput(quota) || '0',
    duration_unit: durationUnit,
    duration_value: durationValue,
    custom_seconds:
      plan.custom_seconds && plan.custom_seconds > 0 ? String(plan.custom_seconds) : '',
    quota_reset_period: resetPeriod,
    quota_reset_custom_seconds:
      plan.quota_reset_custom_seconds && plan.quota_reset_custom_seconds > 0
        ? String(plan.quota_reset_custom_seconds)
        : '',
    max_purchase_per_user: String(plan.max_purchase_per_user ?? 0),
    sort_order: String(plan.sort_order ?? 0),
    allow_balance_pay: plan.allow_balance_pay !== false,
    allow_wallet_overflow: plan.allow_wallet_overflow !== false,
    enabled: plan.enabled !== false,
    upgrade_group: plan.upgrade_group ?? '',
    downgrade_group: plan.downgrade_group ?? '',
    stripe_price_id: plan.stripe_price_id ?? '',
    creem_product_id: plan.creem_product_id ?? '',
    waffo_pancake_product_id: plan.waffo_pancake_product_id ?? '',
  }
}

export function validateSubscriptionPlanForm(
  form: SubscriptionPlanForm,
): SubscriptionPlanValidation {
  const errors: SubscriptionPlanFormErrors = {}

  const title = form.title.trim()
  if (!title) errors.title = messages.titleRequired
  else if (title.length > 128) errors.title = messages.titleTooLong

  const subtitle = form.subtitle.trim()
  if (subtitle.length > 255) errors.subtitle = messages.subtitleTooLong

  const price = parsePlanPrice(form.price)
  if (!form.price.trim()) errors.price = messages.priceRequired
  else if (price === null) errors.price = messages.priceInvalid

  const quota = parsePlanQuotaYuan(form.quota)
  if (quota === null) errors.quota = messages.quotaInvalid

  const durationUnit = isDurationUnit(form.duration_unit) ? form.duration_unit : null
  if (!durationUnit) errors.duration_unit = messages.durationUnitInvalid

  let durationValue: number | null = 0
  let customSeconds: number | null = 0
  if (durationUnit === 'custom') {
    customSeconds = parsePositiveInteger(form.custom_seconds)
    if (customSeconds === null) errors.custom_seconds = messages.customSecondsInvalid
  } else if (durationUnit) {
    durationValue = parsePositiveInteger(form.duration_value)
    if (durationValue === null) errors.duration_value = messages.durationValueInvalid
  }

  const resetPeriod = isResetPeriod(form.quota_reset_period)
    ? form.quota_reset_period
    : null
  if (!resetPeriod) errors.quota_reset_period = messages.resetPeriodInvalid

  let resetCustomSeconds: number | null = 0
  if (resetPeriod === 'custom') {
    resetCustomSeconds = parsePositiveInteger(form.quota_reset_custom_seconds)
    if (resetCustomSeconds === null) {
      errors.quota_reset_custom_seconds = messages.resetCustomSecondsInvalid
    }
  }

  const maxPurchase = parseNonNegativeInteger(form.max_purchase_per_user)
  if (maxPurchase === null) errors.max_purchase_per_user = messages.maxPurchaseInvalid

  const sortOrder = parseInteger(form.sort_order)
  if (sortOrder === null) errors.sort_order = messages.sortOrderInvalid

  const upgradeGroup = form.upgrade_group.trim()
  if (upgradeGroup.length > 64) errors.upgrade_group = messages.groupTooLong
  const downgradeGroup = form.downgrade_group.trim()
  if (downgradeGroup.length > 64) errors.downgrade_group = messages.groupTooLong

  const stripePriceId = form.stripe_price_id.trim()
  const creemProductId = form.creem_product_id.trim()
  const waffoProductId = form.waffo_pancake_product_id.trim()
  if (stripePriceId.length > 128) errors.stripe_price_id = messages.providerIdTooLong
  if (creemProductId.length > 128) errors.creem_product_id = messages.providerIdTooLong
  if (waffoProductId.length > 128) {
    errors.waffo_pancake_product_id = messages.providerIdTooLong
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors }

  return {
    ok: true,
    input: {
      title,
      subtitle,
      price_amount: price ?? 0,
      currency: 'USD',
      duration_unit: durationUnit ?? 'month',
      duration_value: durationValue ?? 0,
      custom_seconds: customSeconds ?? 0,
      enabled: form.enabled,
      sort_order: sortOrder ?? 0,
      allow_balance_pay: form.allow_balance_pay,
      allow_wallet_overflow: form.allow_wallet_overflow,
      stripe_price_id: stripePriceId,
      creem_product_id: creemProductId,
      waffo_pancake_product_id: waffoProductId,
      max_purchase_per_user: maxPurchase ?? 0,
      upgrade_group: upgradeGroup,
      downgrade_group: downgradeGroup,
      total_amount: quota ?? 0,
      quota_reset_period: resetPeriod ?? 'never',
      quota_reset_custom_seconds: resetCustomSeconds ?? 0,
    },
  }
}
