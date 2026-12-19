import { describe, expect, it } from 'vitest'

import {
  auditAction,
  auditCategoryKey,
  auditDateRangeToTimestamps,
  auditFailureReason,
  auditMethod,
  auditRoleKey,
  auditRoute,
  auditStatus,
  formatAuditOther,
  hasAuditMetadata,
  isValidTokenFingerprint,
  maskTokenRef,
  normalizeAuditLog,
  normalizeTokenFingerprint,
} from '../audit-api'

const FULL_REF = 'abcdef0123456789'.repeat(4)

describe('audit token fingerprint helpers', () => {
  it('normalizes user input to trimmed lowercase and validates only 64 hex chars or empty', () => {
    expect(normalizeTokenFingerprint(`  ${FULL_REF.toUpperCase()} `)).toBe(FULL_REF)
    expect(isValidTokenFingerprint('')).toBe(true)
    expect(isValidTokenFingerprint(FULL_REF)).toBe(true)
    expect(isValidTokenFingerprint(FULL_REF.toUpperCase())).toBe(false)
    expect(isValidTokenFingerprint(FULL_REF.slice(1))).toBe(false)
    expect(isValidTokenFingerprint('z'.repeat(64))).toBe(false)
  })

  it('masks a full fingerprint to prefix and suffix while leaving short values recognisable', () => {
    expect(maskTokenRef(FULL_REF)).toBe('abcdef01…6789')
    expect(maskTokenRef('short')).toBe('shor…')
    expect(maskTokenRef('')).toBe('')
    expect(maskTokenRef(FULL_REF)).not.toContain(FULL_REF)
  })
})

describe('audit date range conversion', () => {
  it('maps an Asia/Shanghai date range to inclusive Unix seconds', () => {
    expect(auditDateRangeToTimestamps('2023-11-15', '2023-11-15')).toEqual({
      ok: true,
      start: 1_699_977_600,
      end: 1_700_063_999,
    })
    const empty = auditDateRangeToTimestamps('', '')
    expect(empty.ok).toBe(true)
    if (empty.ok) {
      expect(empty.start).toBeUndefined()
      expect(empty.end).toBeUndefined()
    }
  })

  it('rejects a start date after the end date or malformed dates', () => {
    expect(auditDateRangeToTimestamps('2023-11-16', '2023-11-15')).toEqual({ ok: false })
    expect(auditDateRangeToTimestamps('not-a-date', '')).toEqual({ ok: false })
  })
})

describe('audit category and role keys', () => {
  it('maps known categories and roles and falls back for unknown values', () => {
    expect(auditCategoryKey('login')).toBe('login')
    expect(auditCategoryKey('security')).toBe('security')
    expect(auditCategoryKey('operation')).toBe('operation')
    expect(auditCategoryKey('access_token')).toBe('access_token')
    expect(auditCategoryKey('custom')).toBe('other')
    expect(auditCategoryKey('')).toBe('other')
    expect(auditRoleKey(100)).toBe('root')
    expect(auditRoleKey(10)).toBe('admin')
    expect(auditRoleKey(1)).toBe('user')
    expect(auditRoleKey(0)).toBe('unknown')
  })
})

describe('audit row normalization and fallbacks', () => {
  it('fills missing top-level fields from other.op and other.audit_info', () => {
    const row = normalizeAuditLog({
      id: 9,
      event_id: 'evt-9',
      user_id: 7,
      username: 'alice',
      actor_role: 10,
      created_at: 1_700_000_000,
      category: 'access_token',
      action: '',
      token_ref: FULL_REF,
      auth_method: 'access_token',
      ip: '203.0.113.5',
      user_agent: 'curl/8',
      method: '',
      route: '',
      status: 0,
      success: true,
      request_id: 'req-9',
      content: '',
      other: {
        op: { action: 'token.key_view', params: { failure_reason: 'scope_denied' } },
        audit_info: { method: 'POST', route: '/api/token/', status: 403, success: false },
      },
    })

    expect(auditAction(row)).toBe('token.key_view')
    expect(auditRoute(row)).toBe('/api/token/')
    expect(auditMethod(row)).toBe('POST')
    expect(auditStatus(row)).toBe(403)
    expect(auditFailureReason(row)).toBe('scope_denied')
    expect(hasAuditMetadata(row)).toBe(true)
  })

  it('derives success from status when success is absent and handles string metadata', () => {
    const ok = normalizeAuditLog({ id: 1, status: 200 })
    expect(ok.success).toBe(true)
    const failed = normalizeAuditLog({ id: 2, status: 403 })
    expect(failed.success).toBe(false)
    const stringOther = normalizeAuditLog({ id: 3, other: '{"op":{"action":"generic"}}' })
    expect(auditAction(stringOther)).toBe('generic')
    expect(hasAuditMetadata(stringOther)).toBe(true)
    expect(hasAuditMetadata(normalizeAuditLog({ id: 4, other: {} }))).toBe(false)
  })

  it('formats metadata as plain text JSON and keeps HTML-looking strings literal', () => {
    const metadata = formatAuditOther({
      op: { action: '<img src=x onerror=alert(1)>', params: { count: 2 } },
    })
    expect(metadata).toContain('"action": "<img src=x onerror=alert(1)>"')
    expect(metadata).toContain('"count": 2')
    expect(formatAuditOther('{"a":1}')).toBe('{\n  "a": 1\n}')
    expect(formatAuditOther('not json')).toBe('not json')
    expect(formatAuditOther(null)).toBe('')
  })
})
