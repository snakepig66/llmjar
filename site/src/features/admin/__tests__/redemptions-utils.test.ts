import { describe, expect, it } from 'vitest'

import { ApiError } from '@/lib/api'

import {
  checkQuotaYuanInput,
  createdKeysFromError,
  formatQuotaYuan,
  maskRedemptionKey,
  parseRedemptionCount,
  quotaToYuanInput,
  redemptionStatusKey,
} from '../redemptions-api'

const PER_UNIT = 1_000_000

describe('redemption quota conversion', () => {
  it('formats system quota as yuan using the site quota-per-unit ratio', () => {
    expect(formatQuotaYuan(10_000_000, PER_UNIT)).toBe('¥10.00')
    expect(formatQuotaYuan(1_500_000, PER_UNIT)).toBe('¥1.50')
    expect(formatQuotaYuan(1, PER_UNIT)).toBe('¥0.000001')
  })

  it('prefills the yuan input with up to six decimals and no trailing zeros', () => {
    expect(quotaToYuanInput(10_000_000, PER_UNIT)).toBe('10')
    expect(quotaToYuanInput(12_345_678, PER_UNIT)).toBe('12.345678')
    expect(quotaToYuanInput(10_050_000, PER_UNIT)).toBe('10.05')
    expect(quotaToYuanInput(1, PER_UNIT)).toBe('0.000001')
  })

  it('converts a yuan input into exact integer quota without float drift', () => {
    expect(checkQuotaYuanInput('10', PER_UNIT)).toEqual({ ok: true, quota: 10_000_000 })
    expect(checkQuotaYuanInput('0.01', PER_UNIT)).toEqual({ ok: true, quota: 10_000 })
    expect(checkQuotaYuanInput('12.345678', PER_UNIT)).toEqual({ ok: true, quota: 12_345_678 })
    expect(checkQuotaYuanInput(' 19.99 ', PER_UNIT)).toEqual({ ok: true, quota: 19_990_000 })
  })

  it('rejects malformed, zero, negative-precision and oversized yuan inputs', () => {
    expect(checkQuotaYuanInput('', PER_UNIT)).toEqual({ ok: false, reason: 'format' })
    expect(checkQuotaYuanInput('abc', PER_UNIT)).toEqual({ ok: false, reason: 'format' })
    expect(checkQuotaYuanInput('-5', PER_UNIT)).toEqual({ ok: false, reason: 'format' })
    expect(checkQuotaYuanInput('0.1234567', PER_UNIT)).toEqual({ ok: false, reason: 'format' })
    expect(checkQuotaYuanInput('0', PER_UNIT)).toEqual({ ok: false, reason: 'positive' })
    expect(checkQuotaYuanInput('0.000000', PER_UNIT)).toEqual({ ok: false, reason: 'positive' })
    expect(checkQuotaYuanInput('9007199255', PER_UNIT)).toEqual({ ok: false, reason: 'range' })
  })

  it('converts quota back to yuan when the configured ratio is not one million', () => {
    expect(quotaToYuanInput(1, 500_000)).toBe('0.000002')
    expect(formatQuotaYuan(4, 500_000)).toBe('¥0.000008')
  })
})

describe('redemption count parsing', () => {
  it('accepts integers between 1 and 100 and rejects everything else', () => {
    expect(parseRedemptionCount('1')).toBe(1)
    expect(parseRedemptionCount('100')).toBe(100)
    expect(parseRedemptionCount(' 7 ')).toBe(7)
    expect(parseRedemptionCount('0')).toBeNull()
    expect(parseRedemptionCount('101')).toBeNull()
    expect(parseRedemptionCount('1.5')).toBeNull()
    expect(parseRedemptionCount('')).toBeNull()
  })
})

describe('redemption row presentation', () => {
  it('derives expired from an unused row whose expiry is in the past', () => {
    const now = 1_700_000_000
    expect(redemptionStatusKey({ status: 1, expired_time: 1_699_999_999 }, now)).toBe('expired')
    expect(redemptionStatusKey({ status: 1, expired_time: 0 }, now)).toBe('unused')
    expect(redemptionStatusKey({ status: 1, expired_time: 1_700_000_001 }, now)).toBe('unused')
    expect(redemptionStatusKey({ status: 2, expired_time: 1 }, now)).toBe('disabled')
    expect(redemptionStatusKey({ status: 3, expired_time: 1 }, now)).toBe('used')
    expect(redemptionStatusKey({ status: 99, expired_time: 0 }, now)).toBe('unknown')
  })

  it('masks full keys in list display while keeping a recognisable prefix and suffix', () => {
    const key = 'ABCDEF1234567890abcdef1234567890'
    const masked = maskRedemptionKey(key)
    expect(masked).toBe('ABCDEF••••••••567890')
    expect(masked).not.toContain(key)
    expect(maskRedemptionKey('short')).toBe('•••••')
  })
})

describe('partial creation key extraction', () => {
  it('recovers the keys already inserted when creation fails mid-way', () => {
    const error = new ApiError(200, undefined, 'Failed to create redemption code', {
      success: false,
      message: 'Failed to create redemption code, please try again later',
      data: ['key-one', 'key-two', '', 42],
    })
    expect(createdKeysFromError(error)).toEqual(['key-one', 'key-two'])
  })

  it('returns no keys for ordinary errors or payloads without data', () => {
    expect(createdKeysFromError(new Error('network'))).toEqual([])
    expect(
      createdKeysFromError(new ApiError(400, undefined, 'Invalid parameters', { data: null })),
    ).toEqual([])
  })
})
