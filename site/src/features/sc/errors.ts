/**
 * SC 商店与账户错误文案。
 *
 * controller/sc.go 的 web 控制台错误是英文 message（个别带稳定 code）；这里按
 * 语义翻译成中文，SC 余额不足单独识别，供购买弹窗给出获取提示。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

const errors = copy.pages.consoleScShop.errors
const CJK = /[\u4e00-\u9fff]/

function match(raw: string, needles: string[]): boolean {
  const lower = raw.toLowerCase()
  return needles.some((needle) => lower.includes(needle))
}

export function isInsufficientSCError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  if (error.code === 'insufficient_sc' || error.status === 402) return true
  return error.message.trim().toLowerCase().includes('insufficient sharer credits')
}

export function isInsufficientStockError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  if (error.code === 'insufficient_stock') return true
  return match(error.message, ['insufficient sc shop stock', 'sc shop stock'])
}

export function scErrorMessage(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')

  if (isInsufficientSCError(error)) return errors.insufficientSc
  if (isInsufficientStockError(error)) return errors.insufficientStock
  if (raw && CJK.test(raw)) return raw

  if (match(raw, ['failed to load sc shop orders'])) return errors.loadOrders
  if (match(raw, ['failed to load sc shop'])) return errors.loadShop
  if (match(raw, ['failed to load sc account'])) return errors.loadAccount
  if (match(raw, ['failed to load sc ledger'])) return errors.loadLedger
  if (match(raw, ['invalid sc order status'])) return errors.invalidStatus

  if (match(raw, ['sc shop item is not available'])) return errors.itemUnavailable
  if (match(raw, ['sc shop item not found'])) return errors.itemNotFound
  if (match(raw, ['quantity must be between 1 and 100'])) {
    return copy.pages.consoleScShop.purchase.errors.quantityInvalid
  }
  if (
    match(raw, [
      'invalid sc shop purchase payload',
      'invalid sc shop purchase',
      'item_id must be a positive integer',
    ])
  ) {
    return errors.invalidPayload
  }
  if (
    match(raw, [
      'failed to process sc shop purchase',
      'failed to process sc request',
      'sc shop item price is invalid',
      'sc shop order total exceeds the supported limit',
    ])
  ) {
    return errors.purchaseFailed
  }

  if (apiError) {
    if (apiError.status === 404) return errors.itemNotFound
    if (apiError.status === 403) return errors.generic
    const mapped = copy.errors[apiError.code as keyof typeof copy.errors]
    if (mapped) return mapped
  }
  return errors.generic
}
