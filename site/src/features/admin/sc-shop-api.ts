/**
 * 运营后台 · SC 商店与积分 API、配置表单模型与校验（/console/ops/sc-shop，root-only）。
 *
 * 后端契约（controller/sc.go、model/sc.go、router/api-router.go）：
 *  - GET    /api/admin/sc-shop/items            { items }（含已下架）
 *  - POST   /api/admin/sc-shop/items            { name, description, price_sc, stock,
 *                                                 enabled, sort_order, image_url }
 *  - PUT    /api/admin/sc-shop/items/:id        同字段全量提交；省略字段保持不变
 *  - DELETE /api/admin/sc-shop/items/:id        被 pending 订单引用时 409
 *  - GET    /api/admin/sc-shop/orders?status=&page=&page_size=  PageInfo<订单 + username>
 *  - POST   /api/admin/sc-shop/orders/:id/fulfill|/:id/cancel  { note? }
 *  - GET/PUT /api/growth/review-config          { daily_reviews_per_channel, sc_review_reward }
 *  - POST   /api/admin/sc/adjust                { user_id, delta, reason }
 *
 * 价格与数量均为整数 SC（不经过金额换算）；图片地址沿用后端 SC 商品校验所复用的
 * sidebar-ads 安全 URL 规则（isSafeAdUrl）。
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import { isSafeAdUrl } from '@/features/ads/api'
import {
  SC_DAILY_REVIEWS_MAX,
  SC_MAX_BALANCE,
  SC_NOTE_MAX_RUNES,
  SC_REVIEW_REWARD_MAX,
  SC_SHOP_MAX_DESCRIPTION_RUNES,
  SC_SHOP_MAX_IMAGE_URL_RUNES,
  SC_SHOP_MAX_NAME_RUNES,
  SC_SHOP_MAX_PRICE_SC,
  SC_SHOP_MAX_SORT_ORDER,
  SC_SHOP_MAX_STOCK,
  SC_SHOP_MEDAL_CODE_RUNES,
  SC_SHOP_STOCK_UNLIMITED,
  scTextLength,
  type ReviewRewardConfig,
  type SCAdjustResult,
  type SCOrderAdminView,
  type SCOrderStatus,
  type SCPage,
  type SCShopItem,
} from '@/features/sc/sc'

export const ADMIN_SC_QUERY_PREFIX = ['admin', 'sc-shop'] as const
export const ADMIN_SC_ITEMS_QUERY_KEY = [...ADMIN_SC_QUERY_PREFIX, 'items'] as const
export const ADMIN_SC_ORDERS_QUERY_KEY = [...ADMIN_SC_QUERY_PREFIX, 'orders'] as const
export const REVIEW_REWARD_CONFIG_QUERY_KEY = ['growth', 'review-config'] as const
export const ADMIN_SC_ORDERS_PAGE_SIZE = 10

export interface SCShopItemPayload {
  name: string
  description: string
  price_sc: number
  stock: number
  enabled: boolean
  sort_order: number
  image_url: string
  medal_code: string
}

export interface SCShopItemFormState {
  name: string
  description: string
  price: string
  stock: string
  sortOrder: string
  imageUrl: string
  medalCode: string
  enabled: boolean
}

export type SCShopItemFieldErrors = Partial<
  Record<
    'name' | 'description' | 'price' | 'stock' | 'sortOrder' | 'imageUrl' | 'medalCode',
    string
  >
>

export interface SCShopItemValidation {
  payload: SCShopItemPayload | null
  errors: SCShopItemFieldErrors
}

export interface ReviewRewardConfigFormState {
  daily: string
  reward: string
}

export type ReviewRewardConfigFieldErrors = Partial<Record<'daily' | 'reward', string>>

export interface ReviewRewardConfigValidation {
  payload: ReviewRewardConfig | null
  errors: ReviewRewardConfigFieldErrors
}

export interface SCAdjustFormState {
  userId: string
  delta: string
  reason: string
}

export type SCAdjustFieldErrors = Partial<Record<'userId' | 'delta' | 'reason', string>>

export interface SCAdjustPayload {
  user_id: number
  delta: number
  reason: string
}

export interface SCAdjustValidation {
  payload: SCAdjustPayload | null
  errors: SCAdjustFieldErrors
}

function parseInteger(raw: string, min: number, max: number): number | null {
  const text = raw.trim()
  if (!/^-?\d+$/.test(text)) return null
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < min || value > max) return null
  return value
}

export function scShopItemFormFromItem(item?: SCShopItem | null): SCShopItemFormState {
  if (!item) {
    return {
      name: '',
      description: '',
      price: '',
      stock: '0',
      sortOrder: '0',
      imageUrl: '',
      medalCode: '',
      enabled: false,
    }
  }
  return {
    name: item.name,
    description: item.description,
    price: String(item.price_sc),
    stock: String(item.stock),
    sortOrder: String(item.sort_order),
    imageUrl: item.image_url,
    medalCode: item.medal_code ?? '',
    enabled: item.enabled,
  }
}

/** 表单校验并生成 POST/PUT payload；规则与后端 validateSCShop* 一一对应。 */
export function validateSCShopItemForm(
  form: SCShopItemFormState,
): SCShopItemValidation {
  const validation = copy.pages.adminScShop.itemForm.validation
  const errors: SCShopItemFieldErrors = {}

  const name = form.name.trim()
  if (name === '') errors.name = validation.nameRequired
  else if (scTextLength(name) > SC_SHOP_MAX_NAME_RUNES) {
    errors.name = validation.nameTooLong
  }

  const description = form.description.trim()
  if (scTextLength(description) > SC_SHOP_MAX_DESCRIPTION_RUNES) {
    errors.description = validation.descriptionTooLong
  }

  const price = parseInteger(form.price, 1, SC_SHOP_MAX_PRICE_SC)
  if (price === null) errors.price = validation.priceInvalid

  const stock = parseInteger(form.stock, SC_SHOP_STOCK_UNLIMITED, SC_SHOP_MAX_STOCK)
  if (stock === null) errors.stock = validation.stockInvalid

  const sortOrder = parseInteger(form.sortOrder, 0, SC_SHOP_MAX_SORT_ORDER)
  if (sortOrder === null) errors.sortOrder = validation.sortOrderInvalid

  const imageUrl = form.imageUrl.trim()
  if (imageUrl !== '') {
    if (!isSafeAdUrl(imageUrl)) errors.imageUrl = validation.imageUrlInvalid
    else if (scTextLength(imageUrl) > SC_SHOP_MAX_IMAGE_URL_RUNES) {
      errors.imageUrl = validation.imageUrlTooLong
    }
  }

  const medalCode = form.medalCode.trim().toLowerCase()
  if (scTextLength(medalCode) > SC_SHOP_MEDAL_CODE_RUNES) {
    errors.medalCode = validation.medalCodeTooLong
  }

  if (
    Object.keys(errors).length > 0 ||
    price === null ||
    stock === null ||
    sortOrder === null
  ) {
    return { payload: null, errors }
  }

  return {
    payload: {
      name,
      description,
      price_sc: price,
      stock,
      enabled: form.enabled,
      sort_order: sortOrder,
      image_url: imageUrl,
      medal_code: medalCode,
    },
    errors: {},
  }
}

export function reviewRewardConfigFormFromConfig(
  config: ReviewRewardConfig,
): ReviewRewardConfigFormState {
  return {
    daily: String(config.daily_reviews_per_channel),
    reward: String(config.sc_review_reward),
  }
}

export function validateReviewRewardConfigForm(
  form: ReviewRewardConfigFormState,
): ReviewRewardConfigValidation {
  const validation = copy.pages.adminScShop.reviewConfig.validation
  const errors: ReviewRewardConfigFieldErrors = {}

  const daily = parseInteger(form.daily, 0, SC_DAILY_REVIEWS_MAX)
  if (daily === null) errors.daily = validation.dailyInvalid

  const reward = parseInteger(form.reward, 0, SC_REVIEW_REWARD_MAX)
  if (reward === null) errors.reward = validation.rewardInvalid

  if (Object.keys(errors).length > 0 || daily === null || reward === null) {
    return { payload: null, errors }
  }
  return {
    payload: {
      daily_reviews_per_channel: daily,
      sc_review_reward: reward,
    },
    errors: {},
  }
}

export function validateSCAdjustForm(form: SCAdjustFormState): SCAdjustValidation {
  const validation = copy.pages.adminScShop.adjust.validation
  const errors: SCAdjustFieldErrors = {}

  const userIdText = form.userId.trim()
  const userIdValue = /^\d+$/.test(userIdText) ? Number(userIdText) : Number.NaN
  const userId =
    Number.isSafeInteger(userIdValue) && userIdValue > 0 ? userIdValue : null
  if (userId === null) errors.userId = validation.userIdInvalid

  const deltaText = form.delta.trim()
  const deltaValue = /^[+-]?\d+$/.test(deltaText) ? Number(deltaText) : Number.NaN
  let delta: number | null = null
  if (
    !Number.isSafeInteger(deltaValue) ||
    Math.abs(deltaValue) > SC_MAX_BALANCE
  ) {
    errors.delta = validation.deltaInvalid
  } else if (deltaValue === 0) {
    errors.delta = validation.deltaZero
  } else {
    delta = deltaValue
  }

  const reason = form.reason.trim()
  if (scTextLength(reason) > SC_NOTE_MAX_RUNES) {
    errors.reason = validation.reasonTooLong
  }

  if (Object.keys(errors).length > 0 || userId === null || delta === null) {
    return { payload: null, errors }
  }
  return {
    payload: { user_id: userId, delta, reason },
    errors: {},
  }
}

function normalizePage<T>(
  raw: SCPage<T> | null | undefined,
  page: number,
  pageSize: number,
): SCPage<T> {
  return {
    page: typeof raw?.page === 'number' ? raw.page : page,
    page_size: typeof raw?.page_size === 'number' ? raw.page_size : pageSize,
    total: typeof raw?.total === 'number' ? raw.total : 0,
    items: Array.isArray(raw?.items) ? raw.items : [],
  }
}

export const adminSCShopItemsQuery = () =>
  queryOptions({
    queryKey: ADMIN_SC_ITEMS_QUERY_KEY,
    queryFn: async (): Promise<SCShopItem[]> => {
      const data = await api.get<{ items?: SCShopItem[] }>('/admin/sc-shop/items')
      return Array.isArray(data?.items) ? data.items : []
    },
    staleTime: 10_000,
  })

export const adminSCShopOrdersQuery = (
  status: SCOrderStatus | '',
  page = 1,
  pageSize: number = ADMIN_SC_ORDERS_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...ADMIN_SC_ORDERS_QUERY_KEY, status, page, pageSize],
    queryFn: async (): Promise<SCPage<SCOrderAdminView>> => {
      const data = await api.get<SCPage<SCOrderAdminView>>('/admin/sc-shop/orders', {
        query: { status: status || undefined, page, page_size: pageSize },
      })
      return normalizePage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

export const reviewRewardConfigQuery = () =>
  queryOptions({
    queryKey: REVIEW_REWARD_CONFIG_QUERY_KEY,
    queryFn: async (): Promise<ReviewRewardConfig> => {
      const data = await api.get<ReviewRewardConfig>('/growth/review-config')
      return {
        daily_reviews_per_channel:
          typeof data?.daily_reviews_per_channel === 'number'
            ? data.daily_reviews_per_channel
            : 0,
        sc_review_reward: typeof data?.sc_review_reward === 'number' ? data.sc_review_reward : 0,
      }
    },
    staleTime: 10_000,
  })

export async function createSCShopItem(payload: SCShopItemPayload): Promise<SCShopItem> {
  return api.post<SCShopItem>('/admin/sc-shop/items', payload)
}

export async function updateSCShopItem(
  id: number,
  payload: SCShopItemPayload,
): Promise<SCShopItem> {
  return api.put<SCShopItem>(
    `/admin/sc-shop/items/${encodeURIComponent(String(id))}`,
    payload,
  )
}

export async function deleteSCShopItem(id: number): Promise<{ id: number; deleted: boolean }> {
  return api.delete<{ id: number; deleted: boolean }>(
    `/admin/sc-shop/items/${encodeURIComponent(String(id))}`,
  )
}

export async function fulfillSCOrder(
  id: number,
  note: string,
): Promise<SCOrderAdminView> {
  return api.post<SCOrderAdminView>(
    `/admin/sc-shop/orders/${encodeURIComponent(String(id))}/fulfill`,
    { note },
  )
}

export async function cancelSCOrder(
  id: number,
  note: string,
): Promise<SCOrderAdminView> {
  return api.post<SCOrderAdminView>(
    `/admin/sc-shop/orders/${encodeURIComponent(String(id))}/cancel`,
    { note },
  )
}

export async function saveReviewRewardConfig(
  payload: ReviewRewardConfig,
): Promise<ReviewRewardConfig> {
  return api.put<ReviewRewardConfig>('/growth/review-config', payload)
}

export async function adjustSC(payload: SCAdjustPayload): Promise<SCAdjustResult> {
  return api.post<SCAdjustResult>('/admin/sc/adjust', payload)
}
