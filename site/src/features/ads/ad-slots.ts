/**
 * 侧栏广告租位（My Ads）领域类型、纯函数与前端校验。
 *
 * 后端契约（controller/ad_slots.go、model/ad_slots.go）：
 *  - 六个固定槽位：image_1..image_3、text_1..text_3；
 *  - 金额一律是整数微元（1 元 = 1_000_000 微元），展示统一走 formatYuan；
 *  - 素材仅接受 http(s) 或站内 / 路径（与 sidebar-ads 同一套安全口径），
 *    图片槽需要 image_url + target_url，文字槽需要 text + target_url；
 *  - 订单状态：pending_review / active / rejected / cancelled / expired。
 *
 * 这里只放可独立测试的规则，不发请求；请求与 query 在 ad-slots-api.ts。
 */

import { copy } from '@/copy'
import type { TagTone } from '@/ui'

import { isSafeAdUrl } from './api'

export const AD_SLOT_KEYS = [
  'image_1',
  'image_2',
  'image_3',
  'text_1',
  'text_2',
  'text_3',
] as const

export type AdSlotKey = (typeof AD_SLOT_KEYS)[number]
export type AdSlotKind = 'image' | 'text'
export type AdSlotReason = '' | 'not_rentable' | 'occupied' | 'pending' | 'sale_disabled'

export const AD_ORDER_STATUSES = [
  'pending_review',
  'active',
  'rejected',
  'cancelled',
  'expired',
] as const

export type AdOrderStatus = (typeof AD_ORDER_STATUSES)[number]

export const AD_SLOT_MAX_DAYS = 365
export const AD_SLOT_MAX_URL_RUNES = 2048
export const AD_SLOT_MAX_TEXT_RUNES = 60
export const AD_SLOT_MAX_REJECT_REASON_RUNES = 500

export interface AdSlotSaleConfig {
  enabled: boolean
  image_price_micro_per_day: number
  text_price_micro_per_day: number
  min_days: number
  max_days: number
}

export interface AdSlotOrderSummary {
  id: number
  slot_key: AdSlotKey
  kind: AdSlotKind
  status: AdOrderStatus
  days: number
  price_per_day_micro: number
  total_micro: number
  starts_at: number
  expires_at: number
  created_at: number
  user_id?: number
  username?: string
}

export interface AdSlotView {
  slot_key: AdSlotKey
  kind: AdSlotKind
  rentable: boolean
  available: boolean
  reason: AdSlotReason
  price_per_day_micro: number
  active_order: AdSlotOrderSummary | null
  pending_order: AdSlotOrderSummary | null
}

export interface AdSlotOverview {
  sale: AdSlotSaleConfig
  slots: AdSlotView[]
}

export interface AdOrder {
  id: number
  user_id: number
  slot_key: AdSlotKey
  kind: AdSlotKind
  days: number
  price_per_day_micro: number
  total_micro: number
  status: AdOrderStatus
  image_url: string
  target_url: string
  text: string
  reject_reason: string
  starts_at: number
  expires_at: number
  reviewed_by: number
  reviewed_at: number
  created_at: number
  updated_at: number
}

export interface AdPage<T> {
  page: number
  page_size: number
  total: number
  items: T[]
}

export interface AdCreativeForm {
  imageUrl: string
  targetUrl: string
  text: string
}

export interface AdOrderFormState extends AdCreativeForm {
  slotKey: string
  days: string
}

export interface AdCreativeErrors {
  imageUrl?: string
  targetUrl?: string
  text?: string
}

export interface AdOrderFieldErrors extends AdCreativeErrors {
  slotKey?: string
  days?: string
}

export interface AdOrderMaterialsPayload {
  image_url?: string
  target_url: string
  text?: string
}

export interface AdOrderCreatePayload extends AdOrderMaterialsPayload {
  slot_key: AdSlotKey
  days: number
}

/** 与 Go utf8.RuneCountInString 一致，按 Unicode 码点计数（emoji 算 1 个）。 */
export function adTextLength(value: string): number {
  return Array.from(value).length
}

export function adSlotKeyParts(
  slotKey: string,
): { kind: AdSlotKind; index: number } | null {
  const match = /^(image|text)_([1-3])$/.exec(slotKey)
  if (!match) return null
  return { kind: match[1] as AdSlotKind, index: Number(match[2]) }
}

/** 槽位中文名（图片位 1 / 文字位 2）；未知 key 原样返回。 */
export function adSlotTitle(slotKey: string): string {
  const parts = adSlotKeyParts(slotKey)
  if (!parts) return slotKey
  const slot = copy.pages.consoleAds.slot
  return parts.kind === 'image' ? slot.image(parts.index) : slot.text(parts.index)
}

export function adKindLabel(kind: string): string {
  if (kind === 'image') return copy.pages.consoleAds.slot.kindImage
  if (kind === 'text') return copy.pages.consoleAds.slot.kindText
  return kind
}

export function adSlotReasonTone(available: boolean, reason: string): TagTone {
  if (available) return 'success'
  if (reason === 'pending') return 'warning'
  if (reason === 'occupied') return 'brand'
  return 'neutral'
}

export function adSlotReasonLabel(available: boolean, reason: string): string {
  if (available) return copy.pages.consoleAds.slot.available
  const reasons = copy.pages.consoleAds.slot.reasons
  if (reason === 'pending') return reasons.pending
  if (reason === 'occupied') return reasons.occupied
  if (reason === 'sale_disabled') return reasons.sale_disabled
  return reasons.not_rentable
}

export function adOrderStatusTone(status: string): TagTone {
  if (status === 'pending_review') return 'warning'
  if (status === 'active') return 'success'
  if (status === 'rejected') return 'danger'
  return 'neutral'
}

export function adOrderStatusLabel(status: string): string {
  const labels = copy.pages.consoleAds.status as Record<string, string>
  return labels[status] ?? status
}

/** 精确计算订单总价（BigInt 微元）；非法价格或天数返回 null。 */
export function computeAdTotalMicro(pricePerDayMicro: number, days: number): bigint | null {
  if (
    !Number.isSafeInteger(pricePerDayMicro) ||
    pricePerDayMicro < 0 ||
    !Number.isSafeInteger(days) ||
    days <= 0
  ) {
    return null
  }
  return BigInt(pricePerDayMicro) * BigInt(days)
}

export interface AdTotalPreview {
  days: number
  dailyMicro: number
  totalMicro: bigint
}

/**
 * 下单抽屉的总价预览：只有槽位当前可租且天数落在 sale 配置范围内才给值，
 * 与后端 AdSlotTotalMicro 使用同一整数口径。
 */
export function previewAdTotal(
  overview: AdSlotOverview,
  form: Pick<AdOrderFormState, 'slotKey' | 'days'>,
): AdTotalPreview | null {
  const slot = overview.slots.find(
    (item) => item.slot_key === form.slotKey && item.available,
  )
  if (!slot) return null
  const raw = form.days.trim()
  if (!/^\d+$/.test(raw)) return null
  const days = Number(raw)
  if (
    !Number.isSafeInteger(days) ||
    days < overview.sale.min_days ||
    days > overview.sale.max_days
  ) {
    return null
  }
  const totalMicro = computeAdTotalMicro(slot.price_per_day_micro, days)
  if (totalMicro === null) return null
  return { days, dailyMicro: slot.price_per_day_micro, totalMicro }
}

/** active 订单剩余天数（向上取整，已过期或非法返回 0）。 */
export function remainingAdDays(expiresAt: number, nowMs: number = Date.now()): number {
  if (!Number.isFinite(expiresAt) || expiresAt <= 0) return 0
  const remainingMs = expiresAt * 1000 - nowMs
  if (remainingMs <= 0) return 0
  return Math.ceil(remainingMs / 86_400_000)
}

export interface AdCreativeValidation {
  payload: AdOrderMaterialsPayload | null
  errors: AdCreativeErrors
}

/** 按槽位类型校验素材，错误文案与后端 validateAdOrderMaterials 一一对应。 */
export function validateAdCreative(
  kind: AdSlotKind,
  form: AdCreativeForm,
): AdCreativeValidation {
  const validation = copy.pages.consoleAds.validation
  const errors: AdCreativeErrors = {}
  const imageUrl = form.imageUrl.trim()
  const targetUrl = form.targetUrl.trim()
  const text = form.text.trim()

  if (!targetUrl) errors.targetUrl = validation.targetUrlRequired
  else if (!isSafeAdUrl(targetUrl)) errors.targetUrl = validation.targetUrlInvalid
  else if (adTextLength(targetUrl) > AD_SLOT_MAX_URL_RUNES) {
    errors.targetUrl = validation.targetUrlTooLong
  }

  if (kind === 'image') {
    if (!imageUrl) errors.imageUrl = validation.imageUrlRequired
    else if (!isSafeAdUrl(imageUrl)) errors.imageUrl = validation.imageUrlInvalid
    else if (adTextLength(imageUrl) > AD_SLOT_MAX_URL_RUNES) {
      errors.imageUrl = validation.imageUrlTooLong
    }
    if (Object.keys(errors).length > 0) return { payload: null, errors }
    return { payload: { image_url: imageUrl, target_url: targetUrl }, errors }
  }

  if (!text) errors.text = validation.textRequired
  else if (adTextLength(text) > AD_SLOT_MAX_TEXT_RUNES) {
    errors.text = validation.textTooLong
  }
  if (Object.keys(errors).length > 0) return { payload: null, errors }
  return { payload: { target_url: targetUrl, text }, errors }
}

export interface AdOrderValidation {
  payload: AdOrderCreatePayload | null
  errors: AdOrderFieldErrors
  kind: AdSlotKind | null
}

/** 校验整笔下单：可租槽位、天数范围与该槽位类型的素材。 */
export function validateAdOrderForm(
  overview: AdSlotOverview,
  form: AdOrderFormState,
): AdOrderValidation {
  const validation = copy.pages.consoleAds.validation
  const errors: AdOrderFieldErrors = {}
  const slot = overview.slots.find((item) => item.slot_key === form.slotKey)

  if (!slot) {
    errors.slotKey = validation.slotRequired
  } else if (!slot.available) {
    errors.slotKey = validation.slotUnavailable
  }

  let days: number | null = null
  const rawDays = form.days.trim()
  if (!/^\d+$/.test(rawDays)) {
    errors.days = validation.daysInvalid
  } else {
    days = Number(rawDays)
    if (
      !Number.isSafeInteger(days) ||
      days < overview.sale.min_days ||
      days > overview.sale.max_days
    ) {
      errors.days = validation.daysRange(overview.sale.min_days, overview.sale.max_days)
      days = null
    }
  }

  let creativePayload: AdOrderMaterialsPayload | null = null
  if (slot) {
    const creative = validateAdCreative(slot.kind, form)
    Object.assign(errors, creative.errors)
    creativePayload = creative.payload
  }

  if (
    Object.keys(errors).length > 0 ||
    !slot ||
    !slot.available ||
    days === null ||
    !creativePayload
  ) {
    return { payload: null, errors, kind: slot?.kind ?? null }
  }

  return {
    payload: {
      slot_key: slot.slot_key,
      days,
      ...creativePayload,
    },
    errors: {},
    kind: slot.kind,
  }
}
