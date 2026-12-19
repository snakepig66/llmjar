/**
 * 运营后台 · 广告租位 API、配置表单模型与校验（/console/ops/ad-slots，root-only）。
 *
 * 后端契约（controller/ad_slots.go、router/api-router.go，整组 RootAuth）：
 *  - GET  /api/admin/ad-slots/status?days=N           { sale, slots[6], stats }
 *  - PUT  /api/admin/ad-slots/config                  { enabled, image_price_micro_per_day,
 *                                                       text_price_micro_per_day, min_days, max_days }
 *  - GET  /api/admin/ad-slots/orders?status=&page=&page_size=  PageInfo<AdOrder + username>
 *  - POST /api/admin/ad-slots/orders/:id/approve      仅 pending_review；发布素材并开始计时
 *  - POST /api/admin/ad-slots/orders/:id/reject       { note? }；拒绝并全额退款
 *
 * 前端把日价按“元”编辑，提交前用 parseYuanToMicro 精确换算为整数微元（绝不经过
 * 浮点）；启用销售时两项日价都必须大于 0，天数 1..365 且 max >= min，与后端一致。
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import {
  microToYuanInput,
  parseYuanToMicro,
} from '@/features/console/format'
import {
  AD_SLOT_MAX_DAYS,
  type AdOrder,
  type AdOrderStatus,
  type AdPage,
  type AdSlotSaleConfig,
  type AdSlotView,
} from '@/features/ads/ad-slots'

export const ADMIN_AD_SLOTS_QUERY_PREFIX = ['admin', 'ad-slots'] as const
export const ADMIN_AD_ORDERS_PAGE_SIZE = 20
export const AD_SLOT_STATS_WINDOWS = [7, 14, 30] as const

export interface AdSlotAdminStats {
  days: number
  window_start: number
  window_end: number
  new_orders: number
  active_orders: number
  pending_orders: number
  income_total_micro: number
  impressions: number
  clicks: number
}

export interface AdSlotAdminStatus {
  sale: AdSlotSaleConfig
  slots: AdSlotView[]
  stats: AdSlotAdminStats | null
}

export interface AdOrderAdminView extends AdOrder {
  username: string
}

export interface AdSlotsConfigForm {
  enabled: boolean
  imagePrice: string
  textPrice: string
  minDays: string
  maxDays: string
}

export type AdSlotsConfigErrors = Partial<
  Record<'imagePrice' | 'textPrice' | 'minDays' | 'maxDays', string>
>

export interface AdSlotsConfigValidation {
  payload: AdSlotSaleConfig | null
  errors: AdSlotsConfigErrors
}

/** 已保存的 sale 配置 → 表单（日价微元 → 元输入；停用时 0 显示为空）。 */
export function adSlotsConfigFromSale(sale: AdSlotSaleConfig): AdSlotsConfigForm {
  return {
    enabled: sale.enabled,
    imagePrice: microToYuanInput(sale.image_price_micro_per_day),
    textPrice: microToYuanInput(sale.text_price_micro_per_day),
    minDays: String(sale.min_days),
    maxDays: String(sale.max_days),
  }
}

/** 仅比较影响表单的 sale 字段，避免切换统计窗口时重设正在编辑的表单。 */
export function adSlotsSaleSignature(sale: AdSlotSaleConfig): string {
  return [
    sale.enabled,
    sale.image_price_micro_per_day,
    sale.text_price_micro_per_day,
    sale.min_days,
    sale.max_days,
  ].join('|')
}

/** 表单校验并生成 PUT payload；错误按字段返回，页面在对应输入框下方展示。 */
export function validateAdSlotsConfigForm(
  form: AdSlotsConfigForm,
): AdSlotsConfigValidation {
  const validation = copy.pages.adminAdSlots.config.validation
  const errorsCopy = copy.pages.adminAdSlots.errors
  const errors: AdSlotsConfigErrors = {}

  function parsePrice(
    raw: string,
    field: 'imagePrice' | 'textPrice',
  ): number | null {
    const text = raw.trim()
    const formatMessage =
      field === 'imagePrice' ? validation.imagePriceFormat : validation.textPriceFormat
    const positiveMessage =
      field === 'imagePrice' ? validation.imagePricePositive : validation.textPricePositive
    const negativeMessage =
      field === 'imagePrice' ? errorsCopy.imagePriceNegative : errorsCopy.textPriceNegative
    if (text.startsWith('-')) {
      errors[field] = negativeMessage
      return null
    }
    const micro = text === '' ? 0 : parseYuanToMicro(text)
    if (micro === null) {
      errors[field] = formatMessage
      return null
    }
    if (form.enabled && micro <= 0) {
      errors[field] = positiveMessage
      return null
    }
    return micro
  }

  function parseDays(raw: string, field: 'minDays' | 'maxDays'): number | null {
    const text = raw.trim()
    const message =
      field === 'minDays' ? validation.minDaysInvalid : validation.maxDaysInvalid
    if (!/^\d+$/.test(text)) {
      errors[field] = message
      return null
    }
    const value = Number(text)
    if (!Number.isSafeInteger(value) || value < 1 || value > AD_SLOT_MAX_DAYS) {
      errors[field] = message
      return null
    }
    return value
  }

  const imageMicro = parsePrice(form.imagePrice, 'imagePrice')
  const textMicro = parsePrice(form.textPrice, 'textPrice')
  const minDays = parseDays(form.minDays, 'minDays')
  const maxDays = parseDays(form.maxDays, 'maxDays')
  if (minDays !== null && maxDays !== null && maxDays < minDays) {
    errors.maxDays = validation.maxDaysTooSmall
  }

  if (
    Object.keys(errors).length > 0 ||
    imageMicro === null ||
    textMicro === null ||
    minDays === null ||
    maxDays === null
  ) {
    return { payload: null, errors }
  }

  return {
    payload: {
      enabled: form.enabled,
      image_price_micro_per_day: imageMicro,
      text_price_micro_per_day: textMicro,
      min_days: minDays,
      max_days: maxDays,
    },
    errors: {},
  }
}

export const adminAdSlotsStatusQuery = (days: number) =>
  queryOptions({
    queryKey: [...ADMIN_AD_SLOTS_QUERY_PREFIX, 'status', days],
    queryFn: () =>
      api.get<AdSlotAdminStatus>('/admin/ad-slots/status', { query: { days } }),
    placeholderData: (previous) => previous,
    staleTime: 10_000,
  })

export const adminAdSlotsOrdersQuery = (
  status: AdOrderStatus | '',
  page: number,
  pageSize: number = ADMIN_AD_ORDERS_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...ADMIN_AD_SLOTS_QUERY_PREFIX, 'orders', status, page, pageSize],
    queryFn: () =>
      api.get<AdPage<AdOrderAdminView>>('/admin/ad-slots/orders', {
        query: { status: status || undefined, page, page_size: pageSize },
      }),
    staleTime: 10_000,
  })

export async function saveAdSlotsConfig(
  payload: AdSlotSaleConfig,
): Promise<AdSlotSaleConfig> {
  return api.put<AdSlotSaleConfig>('/admin/ad-slots/config', payload)
}

export async function approveAdOrder(orderId: number): Promise<AdOrderAdminView> {
  return api.post<AdOrderAdminView>(`/admin/ad-slots/orders/${orderId}/approve`)
}

export async function rejectAdOrder(
  orderId: number,
  note: string,
): Promise<AdOrderAdminView> {
  return api.post<AdOrderAdminView>(`/admin/ad-slots/orders/${orderId}/reject`, { note })
}
