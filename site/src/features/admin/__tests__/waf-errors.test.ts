import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adminErrorMessage } from '../errors'

const wafErrors = copy.pages.adminWaf.errors
const adminCommon = copy.pages.adminCommon

describe('adminErrorMessage: WAF bans', () => {
  it('maps config validation, load and save failures', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid WAF config payload')),
    ).toBe(wafErrors.invalidConfigPayload)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'default_ban_minutes must be between 1 and 43200'),
      ),
    ).toBe(wafErrors.defaultMinutesInvalid)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to load WAF config')),
    ).toBe(wafErrors.loadConfig)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to save WAF config')),
    ).toBe(wafErrors.saveConfigFailed)
  })

  it('maps ban payload and field validation failures', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid WAF ban payload')),
    ).toBe(wafErrors.invalidBody)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'ip must be a valid IPv4 or IPv6 address'),
      ),
    ).toBe(wafErrors.invalidIp)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'minutes must be between 1 and 43200')),
    ).toBe(wafErrors.minutesInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'reason must not exceed 255 characters')),
    ).toBe(wafErrors.reasonTooLong)
    expect(adminErrorMessage(new ApiError(400, undefined, 'reason is required'))).toBe(
      wafErrors.reasonRequired,
    )
  })

  it('maps conflict, not-found and list failures', () => {
    expect(
      adminErrorMessage(new ApiError(409, undefined, 'IP is already banned')),
    ).toBe(wafErrors.alreadyBanned)
    expect(
      adminErrorMessage(new ApiError(409, undefined, 'IP ban is not active')),
    ).toBe(wafErrors.notActive)
    expect(adminErrorMessage(new ApiError(404, undefined, 'IP ban not found'))).toBe(
      wafErrors.notFound,
    )
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid WAF ban ID')),
    ).toBe(wafErrors.invalidId)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid IP ban status')),
    ).toBe(wafErrors.invalidStatus)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to load IP bans')),
    ).toBe(wafErrors.loadBans)
  })

  it('maps create and lift failures to the shared WAF action error', () => {
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to create IP ban')),
    ).toBe(wafErrors.actionFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to lift IP ban')),
    ).toBe(wafErrors.actionFailed)
  })

  it('falls back to status-based Chinese copy for unknown WAF errors', () => {
    expect(adminErrorMessage(new ApiError(409, undefined, 'conflict'))).toBe(
      adminCommon.errors.conflict,
    )
    expect(adminErrorMessage(new ApiError(404, undefined, 'gone'))).toBe(
      adminCommon.errors.notFound,
    )
    expect(adminErrorMessage(new ApiError(403, undefined, 'denied'))).toBe(
      adminCommon.errors.forbidden,
    )
  })

  it('maps a WAF-blocked 403 from the middleware to Chinese copy', () => {
    // 带稳定 code 时 ApiError 直接本地化；无 code 的旧响应由 adminErrorMessage 兜底。
    expect(
      adminErrorMessage(new ApiError(403, 'ip_blocked', 'Your IP address is blocked.')),
    ).toBe(copy.errors.ip_blocked)
    expect(
      adminErrorMessage(new ApiError(403, undefined, 'Your IP address is blocked.')),
    ).toBe(wafErrors.ipBlocked)
  })
})
