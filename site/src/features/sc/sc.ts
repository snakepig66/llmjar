/**
 * SC（分享者积分）与 SC 商店的领域类型、展示换算与购买校验。
 *
 * 后端契约（model/sc.go、controller/sc.go）：
 *  - SC 是整数积分，与钱包余额无关，展示沿用整数分组格式，不做金额换算；
 *  - 商品库存 -1 表示不限量，0 表示售罄，正整数为剩余库存；
 *  - 订单状态：pending / fulfilled / cancelled；流水原因：
 *    review_reward / admin_adjust / shop_purchase / shop_refund；
 *  - 购买数量 1..100，总价 = 单价 × 数量（整数精确计算）。
 *
 * 这里只放可独立测试的规则，不发请求；请求与 query 在 api.ts。
 */

import { copy } from '@/copy'
import { formatCount } from '@/features/console/format'
import type { TagTone } from '@/ui'

export const SC_MAX_QUANTITY = 100
export const SC_SHOP_STOCK_UNLIMITED = -1
export const SC_LEDGER_PAGE_SIZE = 20
export const SC_ORDERS_PAGE_SIZE = 10
export const SC_SHOP_MAX_NAME_RUNES = 100
export const SC_SHOP_MAX_DESCRIPTION_RUNES = 500
export const SC_SHOP_MAX_IMAGE_URL_RUNES = 500
/** 商品可绑定一枚荣誉勋章：code 与后端 varchar(32) 一致。 */
export const SC_SHOP_MEDAL_CODE_RUNES = 32
export const SC_SHOP_MAX_PRICE_SC = 1_000_000_000_000
export const SC_SHOP_MAX_STOCK = 1_000_000_000
export const SC_SHOP_MAX_SORT_ORDER = 1_000_000
export const SC_NOTE_MAX_RUNES = 500
export const SC_REVIEW_REWARD_MAX = 1_000_000
export const SC_DAILY_REVIEWS_MAX = 1_000_000
export const SC_MAX_BALANCE = 1_000_000_000_000_000

export const SC_ORDER_STATUSES = ['pending', 'fulfilled', 'cancelled'] as const
export type SCOrderStatus = (typeof SC_ORDER_STATUSES)[number]

export interface SCPage<T> {
  page: number
  page_size: number
  total: number
  items: T[]
}

export interface SCAccount {
  balance: number
  ledger_count: number
}

export interface SCShopItem {
  id: number
  name: string
  description: string
  price_sc: number
  stock: number
  enabled: boolean
  sort_order: number
  image_url: string
  /** 绑定的荣誉勋章 code；订单发货时把该勋章永久授予买家，空表示普通商品。 */
  medal_code?: string
  created_at?: number
  updated_at?: number
}

export interface SCShopOverview {
  balance: number
  items: SCShopItem[]
}

export interface SCLedgerEntry {
  id: number
  delta: number
  reason: string
  ref: string
  note: string
  created_at: number
}

export interface SCOrder {
  id: number
  user_id: number
  item_id: number
  item_name_snapshot: string
  quantity: number
  unit_price_sc: number
  total_sc: number
  status: SCOrderStatus
  note: string
  created_at: number
  updated_at: number
  fulfilled_by: number
  fulfilled_at: number
}

export interface SCOrderAdminView extends SCOrder {
  username: string
}

export interface SCPurchaseInput {
  item_id: number
  quantity: number
}

export interface SCPurchaseResult {
  order: SCOrder
  balance: number
}

export interface SCAdjustResult {
  user_id: number
  balance: number
  delta: number
  ref: string
}

export interface ReviewRewardConfig {
  daily_reviews_per_channel: number
  sc_review_reward: number
}

/** 整数 SC 展示：分组数字 + 单位；非法值保持 em dash。 */
export function formatSC(value: number): string {
  const text = formatCount(value)
  return text === '—' ? text : `${text} SC`
}

/** 带符号的 SC 流水变动："+120 SC" / "-40 SC"。 */
export function formatSCDelta(value: number): string {
  if (!Number.isFinite(value) || !Number.isInteger(value)) return '—'
  if (value > 0) return `+${formatCount(value)} SC`
  return `${formatCount(value)} SC`
}

/** 与 Go utf8.RuneCountInString 一致，按 Unicode 码点计数（emoji 算 1 个）。 */
export function scTextLength(value: string): number {
  return Array.from(value).length
}

/** 是否可购买：已上架且有库存（-1 不限量，正数有限库存，0 售罄）。 */
export function isSCItemAvailable(
  item: Pick<SCShopItem, 'enabled' | 'stock'>,
): boolean {
  return item.enabled && (item.stock === SC_SHOP_STOCK_UNLIMITED || item.stock > 0)
}

export function scStockLabel(stock: number): string {
  const stockCopy = copy.pages.consoleScShop.shop.stock
  if (stock === SC_SHOP_STOCK_UNLIMITED) return stockCopy.unlimited
  if (stock <= 0) return stockCopy.soldOut
  return stockCopy.remaining(stock)
}

export function scOrderStatusLabel(status: string): string {
  const labels = copy.pages.consoleScShop.status as Record<string, string>
  return labels[status] ?? status
}

export function scOrderStatusTone(status: string): TagTone {
  if (status === 'pending') return 'warning'
  if (status === 'fulfilled') return 'success'
  return 'neutral'
}

export function scReasonLabel(reason: string): string {
  const labels = copy.pages.consoleScShop.reasons as Record<string, string>
  return labels[reason] ?? reason
}

/**
 * 订单处理时间：完成订单取 fulfilled_at；取消订单取 updated_at（状态翻转时间）；
 * 待处理订单没有处理时间（返回 0，展示为 em dash）。
 */
export function scOrderProcessedAt(order: SCOrder): number {
  if (order.fulfilled_at > 0) return order.fulfilled_at
  if (order.status !== 'pending' && order.updated_at > 0) return order.updated_at
  return 0
}

export interface SCPurchaseFieldErrors {
  quantity?: string
  stock?: string
  balance?: string
  item?: string
}

export interface SCPurchaseValidation {
  payload: SCPurchaseInput | null
  total: number | null
  errors: SCPurchaseFieldErrors
}

/**
 * 购买弹窗校验：数量 1..100、商品已上架、库存足够、总价不超过当前 SC 余额。
 * 与后端 PurchaseSCShopItem 使用同一整数口径；总价始终用整数乘法精确计算。
 */
export function validateSCPurchase(
  item: SCShopItem,
  balance: number,
  quantityInput: string,
): SCPurchaseValidation {
  const purchase = copy.pages.consoleScShop.purchase
  const errors: SCPurchaseFieldErrors = {}

  if (!item.enabled) {
    errors.item = purchase.errors.itemUnavailable
  } else if (item.stock < SC_SHOP_STOCK_UNLIMITED || item.stock === 0) {
    errors.item = purchase.errors.soldOut
  }

  let quantity: number | null = null
  const raw = quantityInput.trim()
  if (!/^\d+$/.test(raw)) {
    errors.quantity = purchase.errors.quantityInvalid
  } else {
    const parsed = Number(raw)
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > SC_MAX_QUANTITY) {
      errors.quantity = purchase.errors.quantityInvalid
    } else {
      quantity = parsed
    }
  }

  if (quantity === null) {
    return { payload: null, total: null, errors }
  }

  if (item.stock > 0 && quantity > item.stock) {
    errors.stock = purchase.errors.stockInsufficient(item.stock)
  }

  const price = item.price_sc
  if (!Number.isSafeInteger(price) || price <= 0) {
    errors.item = errors.item ?? purchase.errors.itemUnavailable
    return { payload: null, total: null, errors }
  }
  const total = price * quantity
  if (!Number.isSafeInteger(total)) {
    errors.quantity = errors.quantity ?? purchase.errors.totalTooLarge
    return { payload: null, total: null, errors }
  }
  if (total > balance) {
    errors.balance = purchase.errors.balanceInsufficient(
      formatSC(balance),
      formatSC(total),
    )
  }

  if (Object.keys(errors).length > 0) {
    return { payload: null, total, errors }
  }
  return {
    payload: { item_id: item.id, quantity },
    total,
    errors: {},
  }
}
