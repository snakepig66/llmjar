/**
 * 评价接口错误文案。
 *
 * 评价接口沿用上游信封，错误多数只有英文 message；这里按语义翻译成中文，
 * 状态码兜底，不把英文原文直接展示给买家。运营页使用 adminErrorMessage，
 * 其审核相关文案在 features/admin/errors.ts 中单独维护。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

const errors = copy.pages.consoleReviews.errors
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
