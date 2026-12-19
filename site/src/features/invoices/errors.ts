/**
 * 我的发票页错误文案。
 *
 * controller/invoice.go 返回英文 message；这里按语义翻译成中文，状态码兜底，
 * 不把英文原文直接展示给买家。运营页使用 adminErrorMessage，发票相关文案在
 * features/admin/errors.ts 中单独维护。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { formatCents } from './money'

const errors = copy.pages.consoleInvoices.errors
const CJK = /[\u4e00-\u9fff]/

function match(raw: string, needles: string[]): boolean {
  const lower = raw.toLowerCase()
  return needles.some((needle) => lower.includes(needle))
}

export function invoiceErrorMessage(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')

  if (raw && CJK.test(raw)) return raw

  if (match(raw, ['invoice request is not enabled'])) return errors.notEnabled
  if (match(raw, ['this invoice kind is not available'])) return errors.kindUnavailable
  if (match(raw, ['invoice amount exceeds your invoiceable top-up amount'])) {
    return errors.insufficient
  }
  if (match(raw, ['amount_cents must be a positive integer'])) return errors.amountPositive
  const belowMin = /^amount_cents must be at least (\d+)$/.exec(raw.trim())
  if (belowMin) return errors.belowMin(formatCents(BigInt(belowMin[1] ?? '0')))
  if (match(raw, ['title is required'])) return errors.titleRequired
  if (match(raw, ['title must not exceed 100 characters'])) return errors.titleTooLong
  if (match(raw, ['tax_no must not exceed 100 characters'])) return errors.taxNoTooLong
  if (match(raw, ['email must not exceed 255 characters'])) return errors.emailTooLong
  if (match(raw, ['email must be a valid email address'])) return errors.emailInvalid
  if (match(raw, ['an email address is required: the issued invoice is delivered there'])) {
    return errors.emailRequired
  }
  if (match(raw, ['note must not exceed 500 characters'])) return errors.noteTooLong
  if (match(raw, ['invoice request not found'])) return errors.notFound
  if (match(raw, ['this invoice request can no longer be withdrawn'])) {
    return errors.notPendingCancel
  }
  if (match(raw, ['only pending invoice requests can be changed'])) return errors.notPending
  if (match(raw, ['invalid invoice request payload'])) return errors.invalidPayload
  if (match(raw, ['invalid invoice request id'])) return errors.invalidId
  if (match(raw, ['invalid invoice request status'])) return errors.invalidStatus
  if (match(raw, ['failed to load invoice summary'])) return errors.loadSummary
  if (match(raw, ['failed to load invoice requests'])) return errors.loadRequests
  if (match(raw, ['failed to submit invoice request'])) return errors.failedCreate
  if (match(raw, ['failed to cancel invoice request'])) return errors.failedCancel
  if (match(raw, ['failed to process invoice request'])) return errors.failedCreate
  if (match(raw, ['user not found'])) return errors.userNotFound

  if (apiError) {
    if (apiError.status === 403) return errors.generic
    if (apiError.status === 404) return errors.notFound
    if (apiError.status === 409) return errors.conflict
    const mapped = copy.errors[apiError.code as keyof typeof copy.errors]
    if (mapped) return mapped
  }
  return errors.generic
}
