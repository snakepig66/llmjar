/**
 * 评价接口错误文案。
 *
 * 评价接口沿用上游信封，错误多数只有英文 message；这里按语义翻译成中文，
 * 状态码兜底，不把英文原文直接展示给买家。运营页使用 adminErrorMessage，
 * 其审核相关文案在 features/admin/errors.ts 中单独维护。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { isInsufficientSCError } from '@/features/sc/errors'

const errors = copy.pages.consoleReviews.errors
const removalErrors = copy.pages.sellerListingEdit.reviews.remove.errors
const CJK = /[\u4e00-\u9fff]/

function match(raw: string, needles: string[]): boolean {
  const lower = raw.toLowerCase()
  return needles.some((needle) => lower.includes(needle))
}

export function reviewErrorMessage(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')

  if (raw && CJK.test(raw)) return raw

  if (match(raw, ['rating must be between 1 and 5'])) return errors.ratingInvalid
  if (match(raw, ['content must be at most 1000 characters'])) return errors.contentTooLong
  if (match(raw, ['at most 3 images'])) return errors.imagesTooMany
  if (match(raw, ['images must be https urls'])) return errors.imagesInvalid
  if (match(raw, ['only buyers with a successful request'])) return errors.notEligible
  if (match(raw, ['model is not served by this listing'])) return errors.modelNotServed
  if (match(raw, ['listing not found'])) return errors.listingNotFound
  if (
    match(raw, [
      'model is required',
      'model is too long',
      'invalid request body',
      'listing_id must be a positive integer',
    ])
  ) {
    return errors.invalidRequest
  }
  if (
    match(raw, [
      'failed to query',
      'failed to check review eligibility',
      'failed to save review',
      'failed to load review',
      'failed to encode review images',
      'marketplace is not initialized',
      'failed to generate buyer code',
    ])
  ) {
    return errors.serviceUnavailable
  }

  if (apiError) {
    if (apiError.status === 403) return errors.notEligible
    if (apiError.status === 404) return errors.listingNotFound
    const mapped = copy.errors[apiError.code as keyof typeof copy.errors]
    if (mapped) return mapped
  }
  return errors.generic
}

export interface ReviewRemovalErrorInfo {
  message: string
  insufficientSC: boolean
}

/**
 * 卖家消耗 SC 移除差评的错误文案（controller/channel_review.go）。
 *
 * 余额不足单独识别（402 / code=insufficient_sc / 英文原文），让面板展示去 SC
 * 商店的入口；其余错误按后端英文 message 语义翻译，未知回落到通用文案。
 */
export function reviewRemovalErrorMessage(error: unknown): ReviewRemovalErrorInfo {
  if (isInsufficientSCError(error)) {
    return { message: removalErrors.insufficientSC, insufficientSC: true }
  }
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')

  if (raw && CJK.test(raw)) return { message: raw, insufficientSC: false }

  if (match(raw, ['sc review removal is not enabled'])) {
    return { message: removalErrors.disabled, insufficientSC: false }
  }
  if (match(raw, ['only bad reviews can be removed with sc'])) {
    return { message: removalErrors.notBad, insufficientSC: false }
  }
  if (match(raw, ['cannot remove your own review'])) {
    return { message: removalErrors.selfRemoval, insufficientSC: false }
  }
  if (match(raw, ['review not found'])) {
    return { message: removalErrors.notFound, insufficientSC: false }
  }
  if (match(raw, ['review has already been removed'])) {
    return { message: removalErrors.alreadyRemoved, insufficientSC: false }
  }
  if (match(raw, ['invalid review id'])) {
    return { message: removalErrors.invalidReview, insufficientSC: false }
  }
  if (
    match(raw, [
      'failed to remove review with sc',
      'marketplace is not initialized',
      'review store is not initialized',
    ])
  ) {
    return { message: removalErrors.serviceUnavailable, insufficientSC: false }
  }

  if (apiError) {
    if (apiError.status === 404) {
      return { message: removalErrors.notFound, insufficientSC: false }
    }
    if (apiError.status === 409) {
      return { message: removalErrors.alreadyRemoved, insufficientSC: false }
    }
  }
  return { message: removalErrors.generic, insufficientSC: false }
}
