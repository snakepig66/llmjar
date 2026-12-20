/**
 * 成长与权益用户端错误文案。
 *
 * controller/growth.go 返回英文 message；这里按语义翻译成中文，状态码兜底，
 * 不把英文原文直接展示给用户。运营配置页的错误文案在 features/admin/errors.ts。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

const errors = copy.pages.consoleGrowth.errors
const CJK = /[\u4e00-\u9fff]/

function match(raw: string, needles: string[]): boolean {
  const lower = raw.toLowerCase()
  return needles.some((needle) => lower.includes(needle))
}

export function growthErrorMessage(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')

  if (raw && CJK.test(raw)) return raw

  if (match(raw, ['failed to load growth history', 'failed to load growth records'])) {
    return errors.loadHistory
  }
  if (match(raw, ['failed to load growth adjustments', 'failed to load growth adjustment'])) {
    return errors.loadAdjustments
  }
  if (match(raw, ['failed to load free window'])) {
    return errors.loadFreeWindow
  }
  if (match(raw, ['already used this week'])) {
    return errors.freeWindowUsed
  }
  if (match(raw, ['growth tier does not unlock'])) {
    return errors.freeWindowTier
  }
  if (match(raw, ['not available', 'failed to start the free window'])) {
    return errors.freeWindowUnavailable
  }
  if (match(raw, ['failed to load growth tiers', 'failed to load tiers'])) {
    return errors.loadTiers
  }
  if (match(raw, ['failed to load growth', 'failed to get growth', 'failed to load user growth'])) {
    return errors.loadStatus
  }
  if (match(raw, ['failed to load growth status', 'failed to load growth info'])) {
    return errors.loadStatus
  }
  if (match(raw, ['user not found', 'user does not exist'])) return errors.userNotFound
  if (match(raw, ['invalid page', 'invalid page_size', 'invalid pagination'])) {
    return errors.invalidPage
  }

  if (apiError) {
    if (apiError.status === 401) return copy.errors.AUTH_UNAUTHORIZED
    if (apiError.status === 403) return copy.errors.AUTH_INSUFFICIENT_PRIVILEGE
    const mapped = copy.errors[apiError.code as keyof typeof copy.errors]
    if (mapped) return mapped
  }
  return errors.generic
}
