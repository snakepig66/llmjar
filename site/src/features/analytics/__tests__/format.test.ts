import { describe, expect, it } from 'vitest'

import type { AnalyticsCounters, AnalyticsModelRow } from '../api'
import { buildModelRows, dailyToChartSeries } from '../format'

const ZERO: AnalyticsCounters = {
  requests: 0,
  quota: 0,
  prompt_tokens: 0,
  completion_tokens: 0,
  total_tokens: 0,
}

function model(
  name: string,
  requests: number,
  quota: number,
  totalTokens = 0,
): AnalyticsModelRow {
  return {
    model: name,
    requests,
    quota,
    prompt_tokens: Math.round(totalTokens / 2),
    completion_tokens: Math.round(totalTokens / 2),
    total_tokens: totalTokens,
  }
}

describe('dailyToChartSeries', () => {
  it('converts raw quota to 微元 with the site quota_per_unit and keeps total tokens', () => {
    const series = dailyToChartSeries(
      [
        {
          date: '2026-12-18',
          requests: 4,
          quota: 5_000_000,
          prompt_tokens: 1200,
          completion_tokens: 300,
          total_tokens: 1500,
        },
      ],
      500_000,
    )

    expect(series).toEqual([
      {
        date: '2026-12-18',
        requests: 4,
        input_tokens: 1200,
        output_tokens: 300,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        tokens: 1500,
        total_debit_micro: 10_000_000,
        saved_micro: 0,
      },
    ])
  })

  it('treats quota as 微元 1:1 when QUOTA_PER_UNIT is 1,000,000', () => {
    const series = dailyToChartSeries(
      [{ ...ZERO, date: '2026-12-19', requests: 1, quota: 2_500_000, total_tokens: 10 }],
      1_000_000,
    )

    expect(series[0]?.total_debit_micro).toBe(2_500_000)
  })
})

describe('buildModelRows', () => {
  it('orders models by quota with deterministic ties and appends the other tail last', () => {
    const rows = buildModelRows(
      [
        model('model-a', 1, 100),
        model('model-b', 1, 200),
        model('model-c', 5, 100),
        model('model-d', 2, 200),
      ],
      { ...ZERO, requests: 7, quota: 50 },
      'spend',
    )

    expect(rows.map((row) => row.model)).toEqual([
      'model-d',
      'model-b',
      'model-c',
      'model-a',
      'other',
    ])
    expect(rows.at(-1)).toMatchObject({ key: '__other__', isOther: true, requests: 7 })
  })

  it('orders by requests and still keeps the other tail last when its count is highest', () => {
    const rows = buildModelRows(
      [
        model('model-a', 2, 500),
        model('model-b', 9, 100),
        model('model-c', 9, 300),
      ],
      { ...ZERO, requests: 99, quota: 1 },
      'requests',
    )

    expect(rows.map((row) => row.model)).toEqual([
      'model-c',
      'model-b',
      'model-a',
      'other',
    ])
  })

  it('omits the other row when the tail is zero and keeps a real model named other distinct', () => {
    const rows = buildModelRows(
      [model('other', 3, 900), model('model-a', 1, 100)],
      ZERO,
      'spend',
    )

    expect(rows.map((row) => row.model)).toEqual(['other', 'model-a'])
    expect(rows.map((row) => row.key)).toEqual(['other', 'model-a'])
    expect(rows.every((row) => !row.isOther)).toBe(true)
  })
})
