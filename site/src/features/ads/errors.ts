/**
 * 买家广告租位错误文案。
 *
 * controller/ad_slots.go 返回英文 message（部分带 {{min}}/{{max}} 参数已被服务端
 * 替换成数字）；这里按语义映射为中文。余额不足单独识别，供下单抽屉给出钱包入口。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

const page = copy.pages.consoleAds
const errors = page.errors
const validation = page.validation
const CJK = /[\u4e00-\u9fff]/

function match(raw: string, needles: string[]): boolean {
  const lower = raw.toLowerCase()
  return needles.some((needle) => lower.includes(needle))
}

export function isInsufficientBalanceError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  if (error.code === 'insufficient_balance' || error.status === 402) return true
  return error.message.trim().toLowerCase() === 'insufficient balance'
}

export function adErrorMessage(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')

  if (isInsufficientBalanceError(error)) return errors.insufficientBalance
  if (raw && CJK.test(raw)) return raw

  if (match(raw, ['failed to load ad slots'])) return errors.loadSlots
  if (match(raw, ['failed to load ad orders'])) return errors.loadOrders

  const dayRange = /days must be between (\d+) and (\d+)/i.exec(raw)
  if (dayRange) return validation.daysRange(Number(dayRange[1]), Number(dayRange[2]))
  if (match(raw, ['days must be between'])) return errors.daysRange
  if (match(raw, ['invalid days parameter', 'invalid ad slot price or duration'])) {
    return errors.daysInvalid
  }

  if (match(raw, ['image_url is required for image ad slots'])) {
    return validation.imageUrlRequired
  }
  if (match(raw, ['image_url must be an http(s) url or a site-relative path'])) {
    return validation.imageUrlInvalid
  }
  if (match(raw, ['image_url must not exceed'])) return validation.imageUrlTooLong
  if (match(raw, ['target_url is required'])) return validation.targetUrlRequired
  if (match(raw, ['target_url must be an http(s) url or a site-relative path'])) {
    return validation.targetUrlInvalid
  }
  if (match(raw, ['target_url must not exceed'])) return validation.targetUrlTooLong
  if (match(raw, ['text is required for text ad slots'])) return validation.textRequired
  if (match(raw, ['text must not exceed'])) return validation.textTooLong
  if (
    match(raw, [
      'text is only allowed for text ad slots',
      'image_url is only allowed for image ad slots',
    ])
  ) {
    return errors.invalidPayload
  }

  if (match(raw, ['ad order not found'])) return errors.orderNotFound
  if (match(raw, ['only pending review ad orders can be edited'])) {
    return errors.notPendingEdit
  }
  if (match(raw, ['only pending review ad orders can be cancelled'])) {
    return errors.notPendingCancel
  }
  if (match(raw, ['ad order is not pending review'])) return errors.notPending
  if (match(raw, ['ad slot sales are not enabled'])) return errors.saleDisabled
  if (match(raw, ['ad slot is not rentable'])) return errors.notRentable
  if (match(raw, ['ad slot has a pending order'])) return errors.slotPending
  if (match(raw, ['ad slot is occupied'])) return errors.slotOccupied
  if (match(raw, ['ad slot is no longer available'])) return errors.slotUnavailable
  if (match(raw, ['ad slot is no longer held by this order'])) return errors.slotNotHeld
  if (match(raw, ['invalid ad slot'])) return errors.invalidSlot
  if (match(raw, ['total price exceeds the supported wallet limit'])) return errors.totalTooHigh
  if (match(raw, ['failed to reserve balance'])) return errors.reserveFailed
  if (match(raw, ['failed to refund ad order payment'])) return errors.refundFailed
  if (
    match(raw, [
      'invalid ad order payload',
      'invalid ad order materials payload',
      'invalid ad order id',
      'invalid order status',
    ])
  ) {
    return errors.invalidPayload
  }
  if (match(raw, ['failed to process ad order'])) return errors.actionFailed

  if (apiError?.status === 404) return errors.orderNotFound
  if (apiError?.status === 409) return errors.notPending
  return errors.generic
}
