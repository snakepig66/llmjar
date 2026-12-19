/**
 * IP 直连买家端错误文案。
 *
 * controller/direct_ip.go 的错误是英文 message；这里按语义翻译成中文，状态码
 * 兜底，不把英文原文直接展示给买家。运营页使用 adminErrorMessage，直连相关
 * 文案在 features/admin/errors.ts 中单独维护。
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

const errors = copy.pages.consoleDirectIp.errors
const CJK = /[\u4e00-\u9fff]/

function match(raw: string, needles: string[]): boolean {
  const lower = raw.toLowerCase()
  return needles.some((needle) => lower.includes(needle))
}

export function directIpErrorMessage(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null
  const raw = apiError?.message ?? (error instanceof Error ? error.message : '')

  if (raw && CJK.test(raw)) return raw

  if (match(raw, ['ip direct connection is not configured yet'])) return errors.notConfigured
  if (match(raw, ['your cumulative top-ups have not reached the required amount'])) {
    return errors.ineligible
  }
  if (match(raw, ['you already have a request waiting for review'])) return errors.pendingExists
  if (match(raw, ['that address is already in use'])) return errors.addressInUse
  if (match(raw, ['direct ip application not found'])) return errors.applicationNotFound
  if (match(raw, ['only pending ip direct connection applications can be cancelled'])) {
    return errors.notPendingCancel
  }
  if (match(raw, ['only pending ip direct connection applications can be changed'])) {
    return errors.notPending
  }
  if (match(raw, ['invalid ip direct connection application status'])) return errors.invalidStatus
  if (match(raw, ['invalid ip direct connection application id'])) return errors.invalidId
  if (match(raw, ['invalid ip direct connection application payload'])) {
    return errors.invalidPayload
  }
  if (match(raw, ['failed to load ip direct connection status'])) return errors.loadStatus
  if (match(raw, ['failed to load ip direct connection applications'])) {
    return errors.loadApplications
  }
  if (match(raw, ['failed to submit ip direct connection application'])) return errors.failedCreate
  if (match(raw, ['failed to cancel ip direct connection application'])) return errors.failedCancel
  if (match(raw, ['failed to process ip direct connection request'])) return errors.failedCreate
  if (match(raw, ['user not found'])) return errors.userNotFound
  if (match(raw, ['kind must be one of ipv4, ipv6, domain'])) return errors.kindInvalid
  if (match(raw, ['address is required'])) return errors.addressRequired
  if (match(raw, ['address must not exceed'])) return errors.addressTooLong
  if (match(raw, ['address must be a valid ipv4 address'])) return errors.ipv4Invalid
  if (match(raw, ['address must be a valid ipv6 address'])) return errors.ipv6Invalid
  if (match(raw, ['address must be a valid domain name'])) return errors.domainInvalid
  if (match(raw, ['node must be one of the configured node options'])) return errors.nodeNotOption
  if (match(raw, ['node must be 1 to 50 printable characters'])) return errors.nodeInvalid
  if (match(raw, ['note must not exceed 500 characters'])) return errors.noteTooLong

  if (apiError) {
    if (apiError.status === 403) return errors.ineligible
    if (apiError.status === 404) return errors.applicationNotFound
    if (apiError.status === 409) return errors.conflict
    const mapped = copy.errors[apiError.code as keyof typeof copy.errors]
    if (mapped) return mapped
  }
  return errors.generic
}
