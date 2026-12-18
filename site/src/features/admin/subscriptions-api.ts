/**
 * 运营后台 · 订阅管理 API。
 *
 * 后端契约（controller/subscription.go、router/api-router.go）：
 *  - GET    /subscription/admin/plans                    -> [{ plan }]
 *  - POST   /subscription/admin/plans                    -> { plan } 新建
 *  - PUT    /subscription/admin/plans/:id                -> { plan } 编辑
 *  - PATCH  /subscription/admin/plans/:id                -> { enabled } 启停
 *  - GET    /subscription/admin/users/:id/subscriptions  -> [{ subscription }]
 *  - POST   /subscription/admin/users/:id/subscriptions  -> { plan_id } 绑定
 *  - POST   /subscription/admin/user_subscriptions/:id/invalidate
 *  - DELETE /subscription/admin/user_subscriptions/:id
 *
 * 字段语义（model/subscription.go）：price_amount 是金额（元，float），
 * total_amount 是额度单位（生产 QUOTA_PER_UNIT=1,000,000，即 1 quota = 1 微元），
 * 因此额度展示统一走 formatYuan，表单按「元」输入后再换算成额度。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'
import type {
  SubscriptionPlan,
  UserSubscriptionRecord,
} from '@/features/console/subscription'

export const SUBSCRIPTION_DURATION_UNITS = ['year', 'month', 'day', 'hour', 'custom'] as const
export type SubscriptionDurationUnit = (typeof SUBSCRIPTION_DURATION_UNITS)[number]

export const SUBSCRIPTION_RESET_PERIODS = [
  'never',
  'daily',
  'weekly',
  'monthly',
  'custom',
] as const
export type SubscriptionResetPeriod = (typeof SUBSCRIPTION_RESET_PERIODS)[number]

export interface AdminSubscriptionPlan extends SubscriptionPlan {
  stripe_price_id?: string
  creem_product_id?: string
  waffo_pancake_product_id?: string
  created_at?: number
  updated_at?: number
}

/** Request body accepted by POST/PUT /subscription/admin/plans. */
export interface AdminSubscriptionPlanInput {
  id?: number
  title: string
  subtitle: string
  price_amount: number
  currency: string
  duration_unit: SubscriptionDurationUnit
  duration_value: number
  custom_seconds: number
  enabled: boolean
  sort_order: number
  allow_balance_pay: boolean
  allow_wallet_overflow: boolean
  stripe_price_id: string
  creem_product_id: string
  waffo_pancake_product_id: string
  max_purchase_per_user: number
  upgrade_group: string
  downgrade_group: string
  total_amount: number
  quota_reset_period: SubscriptionResetPeriod
  quota_reset_custom_seconds: number
}

/** Notice fields from subscriptionChangeSuccess; message itself is English. */
export interface SubscriptionChangeResult {
  messageKey?: string
  messageParams?: Record<string, unknown>
}

interface AdminSubscriptionPlanRecord {
  plan?: AdminSubscriptionPlan
}

function readChangeResult(raw: unknown): SubscriptionChangeResult | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  if (typeof row.message_key !== 'string' || !row.message_key) return null
  const params =
    row.message_params && typeof row.message_params === 'object'
      ? (row.message_params as Record<string, unknown>)
      : {}
  return { messageKey: row.message_key, messageParams: params }
}

export const adminSubscriptionPlansQuery = () =>
  queryOptions({
    queryKey: ['subscription', 'admin', 'plans'],
    queryFn: async (): Promise<AdminSubscriptionPlan[]> => {
      const rows = await api.get<AdminSubscriptionPlanRecord[]>(
        '/subscription/admin/plans',
      )
      return (Array.isArray(rows) ? rows : [])
        .filter((row): row is { plan: AdminSubscriptionPlan } => Boolean(row?.plan))
        .map((row) => row.plan)
    },
    staleTime: 15_000,
  })

export const adminUserSubscriptionsQuery = (userId: number) =>
  queryOptions({
    queryKey: ['subscription', 'admin', 'users', userId, 'subscriptions'],
    queryFn: async (): Promise<UserSubscriptionRecord[]> => {
      const rows = await api.get<UserSubscriptionRecord[]>(
        `/subscription/admin/users/${userId}/subscriptions`,
      )
      return Array.isArray(rows) ? rows.filter((row) => Boolean(row?.subscription)) : []
    },
    enabled: userId > 0,
    staleTime: 0,
  })

export async function createAdminSubscriptionPlan(
  input: AdminSubscriptionPlanInput,
): Promise<AdminSubscriptionPlan> {
  return api.post<AdminSubscriptionPlan>('/subscription/admin/plans', { plan: input })
}

export async function updateAdminSubscriptionPlan(
  id: number,
  input: AdminSubscriptionPlanInput,
): Promise<void> {
  await api.put<unknown>(`/subscription/admin/plans/${id}`, { plan: { ...input, id } })
}

export async function setAdminSubscriptionPlanEnabled(
  id: number,
  enabled: boolean,
): Promise<void> {
  await api.patch<unknown>(`/subscription/admin/plans/${id}`, { enabled })
}

export async function bindAdminUserSubscription(
  userId: number,
  planId: number,
): Promise<SubscriptionChangeResult | null> {
  const data = await api.post<unknown>(
    `/subscription/admin/users/${userId}/subscriptions`,
    { plan_id: planId },
  )
  return readChangeResult(data)
}

export async function invalidateAdminUserSubscription(
  subscriptionId: number,
): Promise<SubscriptionChangeResult | null> {
  const data = await api.post<unknown>(
    `/subscription/admin/user_subscriptions/${subscriptionId}/invalidate`,
  )
  return readChangeResult(data)
}

export async function deleteAdminUserSubscription(
  subscriptionId: number,
): Promise<SubscriptionChangeResult | null> {
  const data = await api.delete<unknown>(
    `/subscription/admin/user_subscriptions/${subscriptionId}`,
  )
  return readChangeResult(data)
}
