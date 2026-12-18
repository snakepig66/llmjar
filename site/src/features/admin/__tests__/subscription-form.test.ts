import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import {
  emptySubscriptionPlanForm,
  subscriptionPlanToForm,
  validateSubscriptionPlanForm,
  type SubscriptionPlanForm,
} from '../subscription-form'
import type { AdminSubscriptionPlan } from '../subscriptions-api'

const messages = copy.pages.adminSubscriptions.errors

function formWith(overrides: Partial<SubscriptionPlanForm>): SubscriptionPlanForm {
  return { ...emptySubscriptionPlanForm, ...overrides }
}

const basePlan: AdminSubscriptionPlan = {
  id: 3,
  title: '年度包',
  subtitle: '全年额度',
  price_amount: 199.5,
  currency: 'USD',
  duration_unit: 'year',
  duration_value: 1,
  custom_seconds: 0,
  enabled: false,
  sort_order: 5,
  allow_balance_pay: false,
  allow_wallet_overflow: true,
  max_purchase_per_user: 3,
  total_amount: 250_000_000,
  quota_reset_period: 'weekly',
  quota_reset_custom_seconds: 0,
  upgrade_group: 'vip',
  downgrade_group: '',
  stripe_price_id: 'price_1',
  creem_product_id: '',
  waffo_pancake_product_id: 'prod_1',
}

describe('subscriptionPlanToForm', () => {
  it('maps the plan fields to editable form values', () => {
    const form = subscriptionPlanToForm(basePlan)

    expect(form).toMatchObject({
      title: '年度包',
      subtitle: '全年额度',
      price: '199.5',
      quota: '250',
      duration_unit: 'year',
      duration_value: '1',
      quota_reset_period: 'weekly',
      max_purchase_per_user: '3',
      sort_order: '5',
      allow_balance_pay: false,
      allow_wallet_overflow: true,
      enabled: false,
      upgrade_group: 'vip',
      stripe_price_id: 'price_1',
      waffo_pancake_product_id: 'prod_1',
    })
  })

  it('renders a custom period plan with its custom seconds and unlimited quota', () => {
    const form = subscriptionPlanToForm({
      ...basePlan,
      duration_unit: 'custom',
      duration_value: 0,
      custom_seconds: 3600,
      quota_reset_period: 'custom',
      quota_reset_custom_seconds: 600,
      total_amount: 0,
      allow_balance_pay: undefined,
      allow_wallet_overflow: undefined,
      enabled: undefined,
    })

    expect(form.quota).toBe('0')
    expect(form.duration_unit).toBe('custom')
    expect(form.custom_seconds).toBe('3600')
    expect(form.quota_reset_period).toBe('custom')
    expect(form.quota_reset_custom_seconds).toBe('600')
    expect(form.allow_balance_pay).toBe(true)
    expect(form.allow_wallet_overflow).toBe(true)
    expect(form.enabled).toBe(true)
  })
})

describe('validateSubscriptionPlanForm', () => {
  it('builds the request body with trimmed strings and converted quota', () => {
    const result = validateSubscriptionPlanForm(
      formWith({
        title: ' 月度包 ',
        subtitle: ' 每月额度 ',
        price: '9.9',
        quota: '100',
        max_purchase_per_user: '2',
        sort_order: '10',
        upgrade_group: ' vip ',
        downgrade_group: ' default ',
        stripe_price_id: ' price_1 ',
      }),
    )

    if (!result.ok) throw new Error('expected a valid form')
    expect(result.input).toEqual({
      title: '月度包',
      subtitle: '每月额度',
      price_amount: 9.9,
      currency: 'USD',
      duration_unit: 'month',
      duration_value: 1,
      custom_seconds: 0,
      enabled: true,
      sort_order: 10,
      allow_balance_pay: true,
      allow_wallet_overflow: true,
      stripe_price_id: 'price_1',
      creem_product_id: '',
      waffo_pancake_product_id: '',
      max_purchase_per_user: 2,
      upgrade_group: 'vip',
      downgrade_group: 'default',
      total_amount: 100_000_000,
      quota_reset_period: 'never',
      quota_reset_custom_seconds: 0,
    })
  })

  it('accepts price boundaries and rejects out-of-range prices', () => {
    const cases: Array<[string, boolean]> = [
      ['0', true],
      ['9999', true],
      ['9.999999', true],
      ['10000', false],
      ['-1', false],
      ['9.1234567', false],
      ['', false],
      ['abc', false],
    ]
    for (const [price, ok] of cases) {
      const result = validateSubscriptionPlanForm(formWith({ title: '包', price }))
      expect(result.ok, `price=${price}`).toBe(ok)
      if (ok && result.ok) expect(result.input.price_amount).toBe(Number(price))
    }
  })

  it('allows unlimited quota (0/blank) and converts yuan to quota units', () => {
    expect(validateSubscriptionPlanForm(formWith({ title: '包', price: '0', quota: '0' }))).toMatchObject(
      { ok: true, input: { total_amount: 0 } },
    )
    expect(validateSubscriptionPlanForm(formWith({ title: '包', price: '0', quota: '' }))).toMatchObject(
      { ok: true, input: { total_amount: 0 } },
    )
    expect(validateSubscriptionPlanForm(formWith({ title: '包', price: '0', quota: '0.5' }))).toMatchObject(
      { ok: true, input: { total_amount: 500_000 } },
    )

    const negative = validateSubscriptionPlanForm(
      formWith({ title: '包', price: '0', quota: '-1' }),
    )
    expect(negative.ok).toBe(false)
    if (!negative.ok) expect(negative.errors.quota).toBe(messages.quotaInvalid)
  })

  it('requires positive values for the custom duration and custom reset periods', () => {
    const missing = validateSubscriptionPlanForm(
      formWith({
        title: '包',
        price: '0',
        duration_unit: 'custom',
        custom_seconds: '',
        quota_reset_period: 'custom',
        quota_reset_custom_seconds: '0',
      }),
    )
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.errors.custom_seconds).toBe(messages.customSecondsInvalid)
      expect(missing.errors.quota_reset_custom_seconds).toBe(
        messages.resetCustomSecondsInvalid,
      )
    }

    const valid = validateSubscriptionPlanForm(
      formWith({
        title: '包',
        price: '0',
        duration_unit: 'custom',
        duration_value: '3',
        custom_seconds: '3600',
        quota_reset_period: 'custom',
        quota_reset_custom_seconds: '600',
      }),
    )
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.input.duration_value).toBe(0)
      expect(valid.input.custom_seconds).toBe(3600)
      expect(valid.input.quota_reset_custom_seconds).toBe(600)
    }
  })

  it('validates the non-custom duration value and drops stale custom seconds', () => {
    const invalid = validateSubscriptionPlanForm(
      formWith({
        title: '包',
        price: '0',
        duration_unit: 'day',
        duration_value: '0',
        quota_reset_period: 'daily',
        quota_reset_custom_seconds: '600',
      }),
    )
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) {
      expect(invalid.errors.duration_value).toBe(messages.durationValueInvalid)
      expect(invalid.errors.quota_reset_custom_seconds).toBeUndefined()
    }

    const valid = validateSubscriptionPlanForm(
      formWith({
        title: '包',
        price: '0',
        duration_unit: 'day',
        duration_value: '2',
        quota_reset_period: 'daily',
        quota_reset_custom_seconds: '600',
      }),
    )
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.input.duration_value).toBe(2)
      expect(valid.input.custom_seconds).toBe(0)
      expect(valid.input.quota_reset_custom_seconds).toBe(0)
    }
  })

  it('collects field errors for invalid integers, lengths and empty required fields', () => {
    const result = validateSubscriptionPlanForm(
      formWith({
        title: ' ',
        subtitle: 'x'.repeat(256),
        price: '',
        quota: '-1',
        duration_unit: 'day',
        duration_value: '1.5',
        quota_reset_period: 'custom',
        quota_reset_custom_seconds: '0',
        max_purchase_per_user: '-2',
        sort_order: 'abc',
        upgrade_group: 'g'.repeat(65),
        stripe_price_id: 'p'.repeat(129),
      }),
    )

    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected invalid form')
    expect(result.errors).toMatchObject({
      title: messages.titleRequired,
      subtitle: messages.subtitleTooLong,
      price: messages.priceRequired,
      quota: messages.quotaInvalid,
      duration_value: messages.durationValueInvalid,
      quota_reset_custom_seconds: messages.resetCustomSecondsInvalid,
      max_purchase_per_user: messages.maxPurchaseInvalid,
      sort_order: messages.sortOrderInvalid,
      upgrade_group: messages.groupTooLong,
      stripe_price_id: messages.providerIdTooLong,
    })
  })

  it('accepts a negative sort order and treats blank optional integers as zero', () => {
    const result = validateSubscriptionPlanForm(
      formWith({
        title: 'x'.repeat(128),
        price: '1',
        max_purchase_per_user: '',
        sort_order: '-3',
      }),
    )
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.input.max_purchase_per_user).toBe(0)
      expect(result.input.sort_order).toBe(-3)
    }
  })
})
