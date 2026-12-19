import { describe, expect, it } from 'vitest'

import {
  bpsToPercentInput,
  formatTaxRatePercent,
  invoiceFaceCents,
  invoiceTaxCents,
  percentToBps,
} from '../money'

describe('invoice tax calculation', () => {
  it('rounds tax half away from zero in integer cents without floating point', () => {
    expect(invoiceTaxCents(10000n, 600)).toBe(600n)
    expect(invoiceTaxCents(12345n, 600)).toBe(741n)
    expect(invoiceTaxCents(12345n, 1300)).toBe(1605n)
    // 1.5 分 → 2 分；1.44 分 → 1 分；0.5 分 → 1 分；0.06 分 → 0 分。
    expect(invoiceTaxCents(25n, 600)).toBe(2n)
    expect(invoiceTaxCents(24n, 600)).toBe(1n)
    expect(invoiceTaxCents(1n, 5000)).toBe(1n)
    expect(invoiceTaxCents(1n, 600)).toBe(0n)
  })

  it('returns zero tax for zero amounts or non-positive rates', () => {
    expect(invoiceTaxCents(0n, 600)).toBe(0n)
    expect(invoiceTaxCents(10000n, 0)).toBe(0n)
    expect(invoiceTaxCents(10000n, -100)).toBe(0n)
  })

  it('adds tax to the net amount for the face amount', () => {
    expect(invoiceFaceCents(12345n, 600)).toBe(13086n)
    expect(invoiceFaceCents(0n, 600)).toBe(0n)
  })
})

describe('tax rate conversions between basis points and percent', () => {
  it('formats basis points as a percent input value', () => {
    expect(bpsToPercentInput(0)).toBe('0')
    expect(bpsToPercentInput(600)).toBe('6')
    expect(bpsToPercentInput(650)).toBe('6.5')
    expect(bpsToPercentInput(610)).toBe('6.1')
    expect(bpsToPercentInput(609)).toBe('6.09')
    expect(bpsToPercentInput(1)).toBe('0.01')
    expect(bpsToPercentInput(5000)).toBe('50')
  })

  it('formats basis points for display with a trailing percent sign', () => {
    expect(formatTaxRatePercent(600)).toBe('6%')
    expect(formatTaxRatePercent(650)).toBe('6.5%')
    expect(formatTaxRatePercent(1)).toBe('0.01%')
    expect(formatTaxRatePercent(0)).toBe('0%')
  })

  it('parses non-negative percent input with at most two decimals into basis points', () => {
    expect(percentToBps('6')).toBe(600)
    expect(percentToBps('6.5')).toBe(650)
    expect(percentToBps(' 13.5 ')).toBe(1350)
    expect(percentToBps('0.01')).toBe(1)
    expect(percentToBps('50')).toBe(5000)
    expect(percentToBps('50.00')).toBe(5000)
    expect(percentToBps('0')).toBe(0)
  })

  it('rejects malformed or negative percent input', () => {
    for (const raw of ['', 'abc', '-1', '6.123', '6.', '.5', '1,000', 'NaN']) {
      expect(percentToBps(raw)).toBeNull()
    }
  })
})
