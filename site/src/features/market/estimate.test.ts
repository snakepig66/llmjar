import { describe, expect, it } from 'vitest'

import { estimateCostMicro, parseUsageField } from './estimate'

const prices = { input_micro_per_mtok: 1_000_000, output_micro_per_mtok: 2_000_000 }

describe('parseUsageField', () => {
  it('keeps digits and clamps the maximum', () => {
    expect(parseUsageField('1200')).toBe(1200)
    expect(parseUsageField('1,200')).toBe(1200)
    expect(parseUsageField('999999999999999999')).toBe(100_000_000)
  })

  it('reads anything that is not a number as zero', () => {
    expect(parseUsageField('')).toBe(0)
    expect(parseUsageField('abc')).toBe(0)
    expect(parseUsageField('-5')).toBe(5)
  })
})

describe('estimateCostMicro', () => {
  it('prices one request of input and output tokens', () => {
    // 1M input tokens at ¥1/M + 0.5M output tokens at ¥2/M = ¥2 per request.
    const micro = estimateCostMicro(prices, {
      requestsPerDay: 1,
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      days: 1,
    })
    expect(micro).toBe(2_000_000n)
  })

  it('scales by requests and days', () => {
    const micro = estimateCostMicro(prices, {
      requestsPerDay: 1000,
      inputTokens: 2000,
      outputTokens: 800,
      days: 30,
    })
    // per request: 2000×1e6 + 800×2e6 = 3.6e9 micro-per-Mtok → 3600 micro-yuan
    expect(micro).toBe(3600n * 1000n * 30n)
  })

  it('truncates instead of rounding up', () => {
    const micro = estimateCostMicro(
      { input_micro_per_mtok: 1, output_micro_per_mtok: 0 },
      { requestsPerDay: 1, inputTokens: 1, outputTokens: 0, days: 1 },
    )
    expect(micro).toBe(0n)
  })

  it('accepts prices sent as decimal strings', () => {
    const micro = estimateCostMicro(
      { input_micro_per_mtok: '1000000', output_micro_per_mtok: '2000000' },
      { requestsPerDay: 1, inputTokens: 1_000_000, outputTokens: 0, days: 1 },
    )
    expect(micro).toBe(1_000_000n)
  })

  it('returns null when a price is missing or unusable', () => {
    const usage = { requestsPerDay: 1, inputTokens: 1, outputTokens: 1, days: 1 }
    expect(estimateCostMicro(undefined, usage)).toBeNull()
    expect(
      estimateCostMicro({ input_micro_per_mtok: 1.5, output_micro_per_mtok: 2 }, usage),
    ).toBeNull()
  })
})
