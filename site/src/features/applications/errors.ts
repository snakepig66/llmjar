/**
 * 申请中心买家/卖家端错误文案。
 *
 * controller/application.go 返回英文 message；这里按语义翻译成中文，状态码
 * 兜底，不把英文原文直接展示给用户。运营页使用 adminErrorMessage，申请相关
 * 文案在 features/admin/errors.ts 中单独维护。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

const errors = copy.pages.consoleApplications.errors
const CJK = /[\u4e00-\u9fff]/

function match(raw: string, needles: string[]): boolean {
  const lower = raw.toLowerCase()
  return needles.some((needle) => lower.includes(needle))
}

export function applicationErrorMessage(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')

  if (raw && CJK.test(raw)) return raw

  if (match(raw, ['you already have a pending application'])) return errors.pendingExists
  if (match(raw, ['listing not found'])) return errors.listingNotFound
  if (match(raw, ['application not found'])) return errors.applicationNotFound
  if (
    match(raw, [
      'only pending applications can be approved',
      'only pending applications can be rejected',
      'only pending applications can be changed',
    ])
  ) {
    return errors.notPending
  }
  if (match(raw, ['type must be one of certification, new_model, unban'])) {
    return errors.typeInvalid
  }
  if (match(raw, ['listing_id must be omitted for new_model applications'])) {
    return errors.listingMustOmit
  }
  if (match(raw, ['model must be empty for this application type'])) {
    return errors.modelMustEmpty
  }
  if (match(raw, ['listing_id is required'])) return errors.listingRequired
  if (match(raw, ['model is required for new_model applications'])) return errors.modelRequired
  if (match(raw, ['model must not exceed 100 characters'])) return errors.modelTooLong
  if (match(raw, ['model must not contain control characters'])) return errors.modelInvalid
  if (match(raw, ['message is required'])) return errors.messageRequired
  if (match(raw, ['message must not exceed 1000 characters'])) return errors.messageTooLong
  if (match(raw, ['note must not exceed 500 characters'])) return errors.noteTooLong
  if (match(raw, ['invalid application payload', 'invalid application approval payload', 'invalid application rejection payload'])) {
    return errors.invalidPayload
  }
  if (match(raw, ['invalid application id'])) return errors.invalidId
  if (match(raw, ['invalid application type'])) return errors.invalidType
  if (match(raw, ['invalid application status'])) return errors.invalidStatus
  if (match(raw, ['failed to load application'])) return errors.loadApplications
  if (
    match(raw, [
      'failed to submit application',
      'failed to approve application',
      'failed to reject application',
      'failed to process application',
    ])
  ) {
    return errors.failedCreate
  }
  if (match(raw, ['user not found'])) return errors.userNotFound

  if (apiError) {
    if (apiError.status === 403) return errors.generic
    if (apiError.status === 404) return errors.applicationNotFound
    if (apiError.status === 409) return errors.conflict
    const mapped = copy.errors[apiError.code as keyof typeof copy.errors]
    if (mapped) return mapped
  }
  return errors.generic
}
