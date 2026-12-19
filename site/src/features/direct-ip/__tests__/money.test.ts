import { describe, expect, it } from 'vitest'

import {
  centsFromRaw,
  centsToYuanInput,
  formatCents,
  yuanToCents,
} from '../money'

describe('direct-ip money conversion', () => {
  it('converts yuan input to exact integer cents without floating point', () => {
    expect(yuanToCents('19.99')).toBe(1999n)
    expect(yuanToCents('20.58')).toBe(2058n)
    expect(yuanToCents(' 12.3 ')).toBe(1230n)
    expect(yuanToCents('0')).toBe(0n)
    expect(yuanToCents('0.01')).toBe(1n)
    expect(yuanToCents('10000000000')).toBe(1_000_000_000_000n)
  })

  it('rejects malformed or over-precise yuan input', () => {
    expect(yuanToCents('')).toBeNull()
    expect(yuanToCents('12.345')).toBeNull()
    expect(yuanToCents('1,000')).toBeNull()
    expect(yuanToCents('abc')).toBeNull()
    expect(yuanToCents('1.')).toBeNull()
  })

  it('renders exact cents back into a form input', () => {
    expect(centsToYuanInput(12000n)).toBe('120')
    expect(centsToYuanInput(4550n)).toBe('45.5')
    expect(centsToYuanInput(5000n)).toBe('50')
    expect(centsToYuanInput(0n)).toBe('0')
  })

  it('formats integer cents as yuan through the shared formatter', () => {
    expect(formatCents(2058n)).toBe('¥20.58')
    expect(formatCents(12000n)).toBe('¥120.00')
    expect(formatCents(0n)).toBe('¥0')
    expect(formatCents(1_000_000_000_000n)).toBe('¥10,000,000,000.00')
  })

  it('normalizes number, numeric string and bigint cents from API payloads', () => {
    expect(centsFromRaw(2058)).toBe(2058n)
    expect(centsFromRaw('2058')).toBe(2058n)
    expect(centsFromRaw(2058n)).toBe(2058n)
    expect(centsFromRaw(19.99)).toBe(19n)
    expect(centsFromRaw('not-a-number')).toBe(0n)
    expect(centsFromRaw(null)).toBe(0n)
  })
})
