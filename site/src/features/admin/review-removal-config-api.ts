/**
 * 运营后台 · 差评移除配置 API、表单模型与校验。
 *
 * 后端契约（controller/channel_review.go、model/sc.go、router/api-router.go）：
 *  - GET /api/channel-review/config（RootAuth）
 *         -> { sc_remove_bad_cost, bad_rating_threshold }（读侧已归一化）
 *  - PUT /api/channel-review/config { sc_remove_bad_cost, bad_rating_threshold }
 *         -> 归一化后的配置；省略 bad_rating_threshold 时后端按默认 3 保存
 *
 * 写入校验对齐 model.ValidateChannelReviewConfig：成本 0..1,000,000,000,000
 * 的整数（0 关闭），评分上限 0..5 的整数（默认 3；0 表示没有差评）。
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import type { ChannelReviewRemovalConfig } from '@/features/reviews/api'

export const CHANNEL_REVIEW_QUERY_PREFIX = ['channel-review'] as const
export const CHANNEL_REVIEW_ADMIN_CONFIG_QUERY_KEY = [
  ...CHANNEL_REVIEW_QUERY_PREFIX,
  'config',
] as const

export const REVIEW_REMOVAL_MAX_COST = 1_000_000_000_000
export const REVIEW_REMOVAL_MAX_THRESHOLD = 5
export const REVIEW_REMOVAL_DEFAULT_THRESHOLD = 3

export interface ReviewRemovalConfigFormState {
  cost: string
  threshold: string
}

export type ReviewRemovalConfigFieldErrors = Partial<Record<'cost' | 'threshold', string>>

export interface ReviewRemovalConfigValidation {
  payload: ChannelReviewRemovalConfig | null
  errors: ReviewRemovalConfigFieldErrors
}

function configRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
}

/** 读取侧归一化：字段异常时回落到“关闭 + 默认阈值 3”，不让损坏配置扩大可移除范围。 */
export function normalizeReviewRemovalConfig(raw: unknown): ChannelReviewRemovalConfig {
  const row = configRecord(raw)
  const cost = row.sc_remove_bad_cost
  const threshold = row.bad_rating_threshold
  return {
    sc_remove_bad_cost:
      typeof cost === 'number' && Number.isInteger(cost) && cost >= 0 ? cost : 0,
    bad_rating_threshold:
      typeof threshold === 'number' &&
      Number.isInteger(threshold) &&
      threshold >= 0 &&
      threshold <= REVIEW_REMOVAL_MAX_THRESHOLD
        ? threshold
        : REVIEW_REMOVAL_DEFAULT_THRESHOLD,
  }
}

export function reviewRemovalConfigFormFromConfig(
  config: ChannelReviewRemovalConfig,
): ReviewRemovalConfigFormState {
  return {
    cost: String(config.sc_remove_bad_cost),
    threshold: String(config.bad_rating_threshold),
  }
}

function parseInteger(raw: string, min: number, max: number): number | null {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < min || value > max) return null
  return value
}

export function validateReviewRemovalConfigForm(
  form: ReviewRemovalConfigFormState,
): ReviewRemovalConfigValidation {
  const validation = copy.pages.adminReviews.removalConfig.validation
  const errors: ReviewRemovalConfigFieldErrors = {}

  const cost = parseInteger(form.cost, 0, REVIEW_REMOVAL_MAX_COST)
  if (cost === null) errors.cost = validation.costInvalid

  const threshold = parseInteger(form.threshold, 0, REVIEW_REMOVAL_MAX_THRESHOLD)
  if (threshold === null) errors.threshold = validation.thresholdInvalid

  if (Object.keys(errors).length > 0 || cost === null || threshold === null) {
    return { payload: null, errors }
  }
  return {
    payload: { sc_remove_bad_cost: cost, bad_rating_threshold: threshold },
    errors: {},
  }
}

export const channelReviewAdminConfigQuery = () =>
  queryOptions({
    queryKey: CHANNEL_REVIEW_ADMIN_CONFIG_QUERY_KEY,
    queryFn: async (): Promise<ChannelReviewRemovalConfig> =>
      normalizeReviewRemovalConfig(await api.get('/channel-review/config')),
    staleTime: 10_000,
  })

export async function saveChannelReviewConfig(
  payload: ChannelReviewRemovalConfig,
): Promise<ChannelReviewRemovalConfig> {
  return normalizeReviewRemovalConfig(await api.put('/channel-review/config', payload))
}
