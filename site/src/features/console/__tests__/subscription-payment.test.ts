import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ApiError } from '@/lib/api'

import type {
  SubscriptionPlan,
  SubscriptionSelf,
  UserSubscription,
} from '../subscription'
import {
  BALANCE_PAYMENT_ID,
  LAST_SUBSCRIPTION_STORAGE_KEY,
  baselineSubscriptionIds,
  buildSubscriptionMethods,
  clearPendingSubscription,
  hasExternalSubscriptionMethods,
  readPendingSubscription,
  rememberPendingSubscription,
  subscriptionActivated,
  subscriptionPaymentErrorMessage,
} from '../subscription-payment'
import type { TopupInfo } from '../types'

function plan(overrides: Partial<SubscriptionPlan> = {}): SubscriptionPlan {
  return { id: 11, title: '月享套餐', price_amount: 29, ...overrides }
}

function subscription(overrides: Partial<UserSubscription> = {}): UserSubscription {
  return { id: 1, plan_id: 11, status: 'active', ...overrides }
}

const baseInfo: TopupInfo = {
  enable_online_topup: false,
  pay_methods: [],
  min_topup: 1,
  amount_options: null,
  discount: null,
  topup_link: '',
}

const fullInfo: TopupInfo = {
  ...baseInfo,
  enable_online_topup: true,
  enable_stripe_topup: true,
  enable_creem_topup: true,
  enable_waffo_topup: true,
  enable_waffo_pancake_topup: true,
  pay_methods: [
    { name: '支付宝', type: 'alipay', min_topup: '1' },
    { name: 'Stripe', type: 'stripe', min_topup: '5' },
    { name: '微信', type: 'wxpay', min_topup: '1' },
    { name: '支付宝直连', type: 'alipay_direct', min_topup: '1' },
    { name: 'Waffo (Global Payment)', type: 'waffo', min_topup: '1' },
    { name: 'Waffo Pancake', type: 'waffo_pancake', min_topup: '1' },
  ],
}

describe('subscription payment method availability', () => {
  it('keeps only balance when no gateway is enabled or top-up info is unavailable', () => {
    const enabled = plan()
    expect(buildSubscriptionMethods(enabled, undefined)).toEqual([
      { id: BALANCE_PAYMENT_ID, kind: 'balance', label: '余额支付' },
    ])
    expect(buildSubscriptionMethods(enabled, baseInfo)).toEqual([
      { id: BALANCE_PAYMENT_ID, kind: 'balance', label: '余额支付' },
    ])
  })

  it('offers epay, Stripe, Creem and Waffo Pancake in display order', () => {
    const methods = buildSubscriptionMethods(
      plan({
        stripe_price_id: 'price_1',
        creem_product_id: 'prod_1',
        waffo_pancake_product_id: 'waffo_prod_1',
      }),
      fullInfo,
    )
    expect(methods.map((method) => method.id)).toEqual([
      'balance',
      'epay:alipay',
      'epay:wxpay',
      'stripe',
      'creem',
      'waffo_pancake',
    ])
    expect(methods.map((method) => method.label)).toEqual([
      '余额支付',
      '支付宝',
      '微信',
      'Stripe',
      'Creem',
      'Waffo Pancake',
    ])
    // Dedicated top-up gateways must never leak into the epay options.
    expect(methods.some((method) => method.gatewayType === 'alipay_direct')).toBe(false)
    expect(methods.some((method) => method.gatewayType === 'waffo')).toBe(false)
    expect(methods.some((method) => method.gatewayType === 'stripe')).toBe(false)
  })

  it('hides a gateway the plan has no product reference for', () => {
    const methods = buildSubscriptionMethods(
      plan({ stripe_price_id: 'price_1', creem_product_id: '  ' }),
      fullInfo,
    )
    expect(methods.map((method) => method.id)).toContain('stripe')
    expect(methods.map((method) => method.id)).not.toContain('creem')
    expect(methods.map((method) => method.id)).not.toContain('waffo_pancake')
    expect(hasExternalSubscriptionMethods(methods)).toBe(true)
  })

  it('omits epay options when online top-up is disabled even if pay_methods is populated', () => {
    const methods = buildSubscriptionMethods(
      plan({ stripe_price_id: 'price_1' }),
      {
        ...fullInfo,
        enable_online_topup: false,
      },
    )
    expect(methods.map((method) => method.id)).toEqual(['balance', 'stripe'])
  })

  it('drops balance for balance-forbidden plans and returns no option when nothing is configured', () => {
    const balanceBlocked = plan({ allow_balance_pay: false })
    expect(buildSubscriptionMethods(balanceBlocked, baseInfo)).toEqual([])
    expect(hasExternalSubscriptionMethods([])).toBe(false)

    const externalOnly = plan({
      allow_balance_pay: false,
      stripe_price_id: 'price_1',
    })
    const methods = buildSubscriptionMethods(externalOnly, fullInfo)
    expect(methods.map((method) => method.id)).not.toContain('balance')
    expect(methods.map((method) => method.id)).toContain('stripe')
    expect(hasExternalSubscriptionMethods(methods)).toBe(true)
  })
})

describe('pending subscription marker', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  afterEach(() => {
    sessionStorage.clear()
  })

  it('remembers and clears the gateway order reference with the pre-payment baseline', () => {
    rememberPendingSubscription({
      provider: 'creem',
      tradeNo: ' sub_ref_1 ',
      planId: 12,
      baselineIds: [100, 101],
    })
    const stored = JSON.parse(
      sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown>
    expect(stored).toMatchObject({
      provider: 'creem',
      trade_no: 'sub_ref_1',
      plan_id: 12,
      baseline_ids: [100, 101],
    })
    expect(readPendingSubscription()).toMatchObject({
      provider: 'creem',
      trade_no: 'sub_ref_1',
      plan_id: 12,
      baseline_ids: [100, 101],
    })

    clearPendingSubscription()
    expect(sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY)).toBeNull()
    expect(readPendingSubscription()).toBeNull()
  })

  it('stores Stripe returns without an order number', () => {
    rememberPendingSubscription({ provider: 'stripe', planId: 11, baselineIds: [] })
    const pending = readPendingSubscription()
    expect(pending?.provider).toBe('stripe')
    expect(pending?.trade_no).toBeUndefined()
  })

  it('treats corrupt or invalid stored markers as absent', () => {
    sessionStorage.setItem(LAST_SUBSCRIPTION_STORAGE_KEY, 'not-json')
    expect(readPendingSubscription()).toBeNull()

    sessionStorage.setItem(
      LAST_SUBSCRIPTION_STORAGE_KEY,
      JSON.stringify({ provider: 'paypal', plan_id: 11, baseline_ids: [] }),
    )
    expect(readPendingSubscription()).toBeNull()

    sessionStorage.setItem(
      LAST_SUBSCRIPTION_STORAGE_KEY,
      JSON.stringify({ provider: 'epay', plan_id: 0, baseline_ids: [] }),
    )
    expect(readPendingSubscription()).toBeNull()

    sessionStorage.setItem(
      LAST_SUBSCRIPTION_STORAGE_KEY,
      JSON.stringify({ provider: 'epay', plan_id: 11, baseline_ids: ['x', 2] }),
    )
    expect(readPendingSubscription()?.baseline_ids).toEqual([2])
  })
})

describe('baseline and activation detection', () => {
  const now = 1_800_000_000

  function selfWith(records: UserSubscription[]): SubscriptionSelf {
    return {
      billing_preference: 'subscription_first',
      subscriptions: records.map((item) => ({ subscription: item })),
      all_subscriptions: records.map((item) => ({ subscription: item })),
    }
  }

  const pending = {
    provider: 'stripe' as const,
    plan_id: 12,
    baseline_ids: [100],
    at: 0,
  }

  it('collects unique existing subscription ids as the baseline', () => {
    const self: SubscriptionSelf = {
      billing_preference: 'subscription_first',
      subscriptions: [{ subscription: subscription({ id: 101 }) }],
      all_subscriptions: [
        { subscription: subscription({ id: 100 }) },
        { subscription: subscription({ id: 101 }) },
      ],
    }
    expect(baselineSubscriptionIds(self).sort((a, b) => a - b)).toEqual([100, 101])
    expect(baselineSubscriptionIds(undefined)).toEqual([])
  })

  it('detects a new active subscription for the purchased plan after payment', () => {
    const activated = selfWith([
      subscription({ id: 100, plan_id: 12, status: 'active', end_time: now - 60 }),
      subscription({
        id: 101,
        plan_id: 12,
        status: 'active',
        end_time: now + 3600,
      }),
    ])
    expect(subscriptionActivated(activated, pending, now)).toBe(true)
  })

  it('ignores baseline subscriptions, other plans, expired records and cancelled ones', () => {
    const baselineOnly = selfWith([
      subscription({ id: 100, plan_id: 12, status: 'active', end_time: now + 3600 }),
    ])
    expect(subscriptionActivated(baselineOnly, pending, now)).toBe(false)

    const otherPlan = selfWith([
      subscription({ id: 101, plan_id: 11, status: 'active', end_time: now + 3600 }),
    ])
    expect(subscriptionActivated(otherPlan, pending, now)).toBe(false)

    const expired = selfWith([
      subscription({ id: 101, plan_id: 12, status: 'active', end_time: now - 60 }),
    ])
    expect(subscriptionActivated(expired, pending, now)).toBe(false)

    const cancelled = selfWith([
      subscription({ id: 101, plan_id: 12, status: 'cancelled', end_time: now + 3600 }),
    ])
    expect(subscriptionActivated(cancelled, pending, now)).toBe(false)
  })
})

describe('subscription external payment errors', () => {
  it('maps backend gateway failures to Chinese', () => {
    expect(
      subscriptionPaymentErrorMessage(
        new ApiError(200, undefined, 'Stripe is not configured or key is invalid', {
          message_key: 'Stripe is not configured or key is invalid',
        }),
        '失败',
      ),
    ).toBe('该支付方式尚未配置完整，请选择其他支付方式。')

    expect(
      subscriptionPaymentErrorMessage(
        new ApiError(200, undefined, 'Failed to start payment', {
          message_key: 'Failed to start payment',
        }),
        '失败',
      ),
    ).toBe('创建支付订单失败，请稍后重试。')

    expect(
      subscriptionPaymentErrorMessage(
        new ApiError(200, undefined, 'Payment method does not exist', {
          message_key: 'Payment method does not exist',
        }),
        '失败',
      ),
    ).toBe('该支付方式当前不可用，请选择其他支付方式。')
  })

  it('keeps localized validation errors and falls back for unknown input', () => {
    expect(
      subscriptionPaymentErrorMessage(new Error('支付跳转地址无效，请稍后重试。'), '失败'),
    ).toBe('支付跳转地址无效，请稍后重试。')
    expect(subscriptionPaymentErrorMessage(new Error(''), '失败')).toBe('失败')
    expect(subscriptionPaymentErrorMessage('boom', '失败')).toBe('失败')
    expect(
      subscriptionPaymentErrorMessage(new ApiError(500, undefined, 'database error'), '失败'),
    ).toBe('失败')
  })
})
