import { describe, expect, it } from 'vitest'

import { ApiError } from '@/lib/api'

import {
  formatPlanDuration,
  formatPlanPrice,
  formatPlanQuota,
  formatPlanReset,
  subscriptionErrorMessage,
  subscriptionQuota,
  subscriptionStatus,
  type SubscriptionPlan,
  type UserSubscription,
} from '../subscription'

function plan(overrides: Partial<SubscriptionPlan>): SubscriptionPlan {
  return { id: 1, title: '套餐', price_amount: 0, ...overrides }
}

function subscription(overrides: Partial<UserSubscription>): UserSubscription {
  return { id: 1, plan_id: 1, ...overrides }
}

describe('subscription display helpers', () => {
  it('formats price_amount yuan through formatYuan with two decimals', () => {
    expect(formatPlanPrice(plan({ price_amount: 29 }))).toBe('¥29.00')
    expect(formatPlanPrice(plan({ price_amount: 9.9 }))).toBe('¥9.90')
    expect(formatPlanPrice(plan({ price_amount: 0 }))).toBe('¥0')
    expect(formatPlanPrice(plan({ price_amount: Number.NaN }))).toBe('—')
  })

  it('treats zero or missing quota as unlimited and formats quota as money', () => {
    expect(formatPlanQuota(0)).toBe('不限额度')
    expect(formatPlanQuota(undefined)).toBe('不限额度')
    expect(formatPlanQuota(50_000_000)).toBe('¥50.00')
  })

  it('formats duration for fixed units and custom seconds', () => {
    expect(
      formatPlanDuration(plan({ duration_unit: 'month', duration_value: 1 })),
    ).toBe('1 个月')
    expect(formatPlanDuration(plan({ duration_unit: 'year', duration_value: 2 }))).toBe(
      '2 年',
    )
    expect(formatPlanDuration(plan({ duration_unit: 'custom', custom_seconds: 172_800 }))).toBe(
      '2 天',
    )
    expect(formatPlanDuration(plan({ duration_unit: 'custom', custom_seconds: 5_400 }))).toBe(
      '1 小时',
    )
    expect(formatPlanDuration(plan({ duration_unit: 'unknown' }))).toBe('—')
  })

  it('formats the quota reset period including custom intervals', () => {
    expect(formatPlanReset(plan({ quota_reset_period: 'never' }))).toBe('不自动重置')
    expect(formatPlanReset(plan({ quota_reset_period: 'daily' }))).toBe('每日')
    expect(formatPlanReset(plan({ quota_reset_period: 'weekly' }))).toBe('每周')
    expect(formatPlanReset(plan({ quota_reset_period: 'monthly' }))).toBe('每月')
    expect(
      formatPlanReset(plan({ quota_reset_period: 'custom', quota_reset_custom_seconds: 259_200 })),
    ).toBe('每 3 天')
    expect(
      formatPlanReset(plan({ quota_reset_period: 'custom', quota_reset_custom_seconds: 0 })),
    ).toBe('不自动重置')
  })

  it('computes remaining quota and clamps used quota at the total', () => {
    expect(subscriptionQuota(subscription({ amount_total: 0 }))).toEqual({
      unlimited: true,
      totalText: null,
      usedText: null,
      remainingText: '不限额度',
      percent: null,
    })

    expect(
      subscriptionQuota(
        subscription({ amount_total: 50_000_000, amount_used: 12_500_000 }),
      ),
    ).toEqual({
      unlimited: false,
      totalText: '¥50.00',
      usedText: '¥12.50',
      remainingText: '¥37.50',
      percent: 25,
    })

    expect(
      subscriptionQuota(
        subscription({ amount_total: 5_000_000, amount_used: 9_000_000 }),
      ),
    ).toMatchObject({
      usedText: '¥5.00',
      remainingText: '¥0',
      percent: 100,
    })
  })

  it('labels active, expired and cancelled subscriptions', () => {
    const now = 1_800_000_000
    expect(
      subscriptionStatus(
        subscription({ status: 'active', end_time: now + 60 }),
        now,
      ),
    ).toEqual({ label: '生效中', tone: 'success' })
    expect(
      subscriptionStatus(
        subscription({ status: 'active', end_time: now - 60 }),
        now,
      ),
    ).toEqual({ label: '已过期', tone: 'neutral' })
    expect(
      subscriptionStatus(
        subscription({ status: 'cancelled', end_time: now - 60 }),
        now,
      ),
    ).toEqual({ label: '已取消', tone: 'neutral' })
  })

  it('maps known balance-purchase failures to Chinese and keeps the fallback for unknown errors', () => {
    expect(
      subscriptionErrorMessage(
        new ApiError(200, undefined, 'Insufficient balance', {
          message_key: 'Insufficient balance',
        }),
        '购买失败',
      ),
    ).toBe('余额不足，请先充值后再购买。')

    expect(
      subscriptionErrorMessage(
        new ApiError(
          200,
          undefined,
          'Payment, redemption, subscription, and invitation reward features are disabled.',
        ),
        '购买失败',
      ),
    ).toBe('支付、兑换、订阅与邀请奖励相关功能尚未开启，请联系管理员。')

    expect(
      subscriptionErrorMessage(
        new ApiError(200, undefined, 'Purchase limit for this plan has been reached'),
        '购买失败',
      ),
    ).toBe('已达到该套餐的购买次数上限。')

    expect(
      subscriptionErrorMessage(new ApiError(500, undefined, 'database error'), '购买失败'),
    ).toBe('购买失败')

    // External subscription payment failures.
    expect(
      subscriptionErrorMessage(
        new ApiError(200, undefined, 'Stripe is not configured or key is invalid', {
          message_key: 'Stripe is not configured or key is invalid',
        }),
        '购买失败',
      ),
    ).toBe('该支付方式尚未配置完整，请选择其他支付方式。')

    expect(
      subscriptionErrorMessage(
        new ApiError(200, undefined, 'CreemProductId is not configured for this plan'),
        '购买失败',
      ),
    ).toBe('该支付方式尚未配置完整，请选择其他支付方式。')

    expect(
      subscriptionErrorMessage(
        new ApiError(200, undefined, 'Payment method does not exist', {
          message_key: 'Payment method does not exist',
        }),
        '购买失败',
      ),
    ).toBe('该支付方式当前不可用，请选择其他支付方式。')

    expect(
      subscriptionErrorMessage(
        new ApiError(200, undefined, 'Plan amount is too low', {
          message_key: 'Plan amount is too low',
        }),
        '购买失败',
      ),
    ).toBe('套餐价格过低，无法使用在线支付。')

    expect(
      subscriptionErrorMessage(
        new ApiError(200, undefined, 'Failed to start payment', {
          message_key: 'Failed to start payment',
        }),
        '购买失败',
      ),
    ).toBe('创建支付订单失败，请稍后重试。')

    // Coded errors already carry the localized copy from lib/api.ts.
    expect(
      subscriptionErrorMessage(new ApiError(401, 'AUTH_UNAUTHORIZED', 'unauthorized'), '购买失败'),
    ).toBe('登录已失效，请重新登录。')

    expect(subscriptionErrorMessage(new Error('boom'), '购买失败')).toBe('购买失败')
  })
})
