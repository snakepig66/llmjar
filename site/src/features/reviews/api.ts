/**
 * 渠道评价与信誉 API（marketplace/api_reviews.go）。
 *
 * 契约（均为 /api 前缀下的 web 控制台接口）：
 *  - 公开：GET  /marketplace/square/models/:model/reviews?listing_id=&p=&page_size=
 *  - 买家：GET  /marketplace/reviews/eligible
 *          GET  /marketplace/reviews/mine?p=&page_size=
 *          POST /marketplace/reviews { listing_id, model, rating, content, images }
 *  - 卖家：GET  /marketplace/seller/listings/:id/reviews?p=&page_size=
 *  - 运营：GET  /marketplace/admin/reviews?status=&p=&page_size=
 *          POST /marketplace/admin/reviews/:id/hide|show
 *  - 卖家/运营：GET  /channel-review/removal-config（登录态可读，仅返回两个公开配置字段）
 *               POST /channel-review/reviews/:id/remove-sc（卖家消耗 SC 隐藏差评）
 *
 * 公开评价只带匿名买家代号；买家自己的评价不带代号；列表统一是 PageInfo
 * 信封 { page, page_size, total, items }。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

export type ReviewStatus = 'visible' | 'hidden'

export interface ReviewPage<T> {
  page: number
  page_size: number
  total: number
  items: T[]
}

/** 公开评价条目：没有买家真实 id / 邮箱 / seller_id / listing_id。 */
export interface PublicReview {
  id: number
  model: string
  rating: number
  content: string
  images: string[]
  buyer_code: string
  buyer_name: string
  created_at: string
  updated_at: string
}

/** 买家自己的评价（POST 返回与 /reviews/mine）。 */
export interface MyReview {
  id: number
  listing_id: number
  model: string
  rating: number
  content: string
  images: string[]
  status: ReviewStatus
  created_at: string
  updated_at: string
}

/** 卖家视角：在自己的渠道上，可见与已隐藏的评价都返回。 */
export interface SellerReview extends MyReview {
  buyer_code: string
}

/** 运营审核视角：带 listing_id / seller_id，买家仍是匿名代号。 */
export interface AdminReview extends MyReview {
  seller_id: number
  buyer_code: string
}

/** 买家有资格评价的渠道（至少一次成功请求）。 */
export interface EligibleReviewListing {
  listing_id: number
  model: string
  vendor?: string
  label?: string
  success_count: number
  reviewed: boolean
  review_status?: ReviewStatus
}

export interface ReviewSubmission {
  listing_id: number
  model: string
  rating: number
  content: string
  images: string[]
}

export interface ReviewSubmitResult {
  created: boolean
  review: MyReview
}

/** 后端 PageInfo 归一化：缺字段或异常响应永远落到安全的空列表。 */
function normalizePage<T>(
  raw: ReviewPage<T> | null | undefined,
  page: number,
  pageSize: number,
): ReviewPage<T> {
  return {
    page: typeof raw?.page === 'number' ? raw.page : page,
    page_size: typeof raw?.page_size === 'number' ? raw.page_size : pageSize,
    total: typeof raw?.total === 'number' ? raw.total : 0,
    items: Array.isArray(raw?.items) ? raw.items : [],
  }
}

export const publicModelReviewsQuery = (model: string, page = 1, pageSize = 5) =>
  queryOptions({
    queryKey: ['marketplace', 'reviews', 'model', model, page, pageSize],
    queryFn: async (): Promise<ReviewPage<PublicReview>> => {
      const data = await api.get<ReviewPage<PublicReview>>(
        `/marketplace/square/models/${encodeURIComponent(model)}/reviews`,
        { query: { p: page, page_size: pageSize } },
      )
      return normalizePage(data, page, pageSize)
    },
    enabled: model.trim() !== '',
    staleTime: 15_000,
  })

export const eligibleReviewListingsQuery = () =>
  queryOptions({
    queryKey: ['marketplace', 'reviews', 'eligible'],
    queryFn: async (): Promise<EligibleReviewListing[]> => {
      const data = await api.get<{ items?: EligibleReviewListing[] }>(
        '/marketplace/reviews/eligible',
      )
      return Array.isArray(data?.items) ? data.items : []
    },
    staleTime: 10_000,
  })

export const myReviewsQuery = (page = 1, pageSize = 10) =>
  queryOptions({
    queryKey: ['marketplace', 'reviews', 'mine', page, pageSize],
    queryFn: async (): Promise<ReviewPage<MyReview>> => {
      const data = await api.get<ReviewPage<MyReview>>('/marketplace/reviews/mine', {
        query: { p: page, page_size: pageSize },
      })
      return normalizePage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

export const sellerListingReviewsQuery = (listingId: number, page = 1, pageSize = 5) =>
  queryOptions({
    queryKey: ['marketplace', 'reviews', 'seller', listingId, page, pageSize],
    queryFn: async (): Promise<ReviewPage<SellerReview>> => {
      const data = await api.get<ReviewPage<SellerReview>>(
        `/marketplace/seller/listings/${encodeURIComponent(String(listingId))}/reviews`,
        { query: { p: page, page_size: pageSize } },
      )
      return normalizePage(data, page, pageSize)
    },
    enabled: Number.isInteger(listingId) && listingId > 0,
    staleTime: 10_000,
  })

export const adminReviewsQuery = (
  status: ReviewStatus | 'all',
  page = 1,
  pageSize = 10,
) =>
  queryOptions({
    queryKey: ['marketplace', 'reviews', 'admin', status, page, pageSize],
    queryFn: async (): Promise<ReviewPage<AdminReview>> => {
      const data = await api.get<ReviewPage<AdminReview>>('/marketplace/admin/reviews', {
        query: {
          status: status === 'all' ? undefined : status,
          p: page,
          page_size: pageSize,
        },
      })
      return normalizePage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

export async function submitReview(input: ReviewSubmission): Promise<ReviewSubmitResult> {
  return api.post<ReviewSubmitResult>('/marketplace/reviews', input)
}

/**
 * 运营隐藏 / 恢复一条评价。两个端点都是幂等的，并返回更新后的审核行。
 */
export async function setAdminReviewVisibility(
  id: number,
  visible: boolean,
): Promise<AdminReview> {
  const action = visible ? 'show' : 'hide'
  return api.post<AdminReview>(
    `/marketplace/admin/reviews/${encodeURIComponent(String(id))}/${action}`,
  )
}

/** 差评移除公开配置：GET /channel-review/removal-config（UserAuth）。 */
export interface ChannelReviewRemovalConfig {
  sc_remove_bad_cost: number
  bad_rating_threshold: number
}

/** 卖家消耗 SC 隐藏一条差评后的响应：隐藏后的评价、扣费后余额与实际成本。 */
export interface ReviewRemovalResult {
  review: SellerReview
  balance: number
  cost: number
}

/**
 * 配置读取必须严格：字段缺失、类型不对或越界时抛错，卖家面板据此 fail-closed
 * 隐藏移除入口，绝不把损坏的配置当成“可移除”来展示。
 */
function normalizeChannelReviewRemovalConfig(raw: unknown): ChannelReviewRemovalConfig {
  const row =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const cost = row.sc_remove_bad_cost
  const threshold = row.bad_rating_threshold
  if (
    typeof cost !== 'number' ||
    !Number.isInteger(cost) ||
    cost < 0 ||
    typeof threshold !== 'number' ||
    !Number.isInteger(threshold) ||
    threshold < 0 ||
    threshold > 5
  ) {
    throw new Error('invalid channel review removal config')
  }
  return { sc_remove_bad_cost: cost, bad_rating_threshold: threshold }
}

export const channelReviewRemovalConfigQuery = () =>
  queryOptions({
    queryKey: ['channel-review', 'removal-config'],
    queryFn: async (): Promise<ChannelReviewRemovalConfig> =>
      normalizeChannelReviewRemovalConfig(await api.get('/channel-review/removal-config')),
    staleTime: 10_000,
  })

export async function removeReviewWithSC(reviewId: number): Promise<ReviewRemovalResult> {
  return api.post<ReviewRemovalResult>(
    `/channel-review/reviews/${encodeURIComponent(String(reviewId))}/remove-sc`,
  )
}
