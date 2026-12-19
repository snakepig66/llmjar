import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import type { ModelDistributionRow } from '../format'
import { ModelDistribution } from '../components/ModelDistribution'

const page = copy.pages.consoleAnalytics

const ALPHA: ModelDistributionRow = {
  key: 'model-alpha',
  model: 'model-alpha',
  isOther: false,
  requests: 3,
  quota: 4_500_000,
  prompt_tokens: 2000,
  completion_tokens: 700,
  total_tokens: 2700,
}

const BETA: ModelDistributionRow = {
  key: 'model-beta',
  model: 'model-beta',
  isOther: false,
  requests: 9,
  quota: 1_000_000,
  prompt_tokens: 1000,
  completion_tokens: 500,
  total_tokens: 1500,
}

const OTHER: ModelDistributionRow = {
  key: '__other__',
  model: 'other',
  isOther: true,
  requests: 4,
  quota: 500_000,
  prompt_tokens: 200,
  completion_tokens: 100,
  total_tokens: 300,
}

function barWidths(): string[] {
  const list = screen.getByRole('list', { name: page.models.listAria })
  return Array.from(list.querySelectorAll('li')).map((item) => {
    const fill = item.querySelector('div[aria-hidden="true"] > div') as HTMLElement | null
    return fill?.style.width ?? ''
  })
}

afterEach(cleanup)

describe('ModelDistribution', () => {
  it('shows spend, requests and tokens per row, explains truncation and labels the tail bucket', () => {
    render(
      <ModelDistribution
        rows={[ALPHA, BETA, OTHER]}
        sort="spend"
        quotaPerUnit={1_000_000}
        truncated
      />,
    )

    const list = screen.getByRole('list', { name: page.models.listAria })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3)

    expect(within(items[0]!).getByText('model-alpha')).toBeTruthy()
    expect(within(items[0]!).getByText('¥4.50')).toBeTruthy()
    expect(within(items[0]!).getByText('请求数：3')).toBeTruthy()
    expect(within(items[0]!).getByText('tokens：2,700')).toBeTruthy()

    expect(within(items[1]!).getByText('model-beta')).toBeTruthy()
    expect(within(items[1]!).getByText('¥1.00')).toBeTruthy()

    expect(within(items[2]!).getByText(page.models.other)).toBeTruthy()
    expect(within(items[2]!).getByText('¥0.50')).toBeTruthy()

    expect(screen.getByText(page.models.truncated(2))).toBeTruthy()
    // Bars scale to the largest spend: alpha is full width, beta 22%, other 11%.
    expect(barWidths()).toEqual(['100%', '22%', '11%'])
  })

  it('shows requests as the primary value and spend as secondary when sorting by requests', () => {
    render(
      <ModelDistribution
        rows={[BETA, ALPHA, OTHER]}
        sort="requests"
        quotaPerUnit={1_000_000}
        truncated={false}
      />,
    )

    const list = screen.getByRole('list', { name: page.models.listAria })
    const items = within(list).getAllByRole('listitem')

    expect(within(items[0]!).getByText('9')).toBeTruthy()
    expect(within(items[0]!).getByText('实付：¥1.00')).toBeTruthy()
    expect(within(items[1]!).getByText('3')).toBeTruthy()
    expect(within(items[1]!).getByText('实付：¥4.50')).toBeTruthy()
    expect(within(items[2]!).getByText(page.models.other)).toBeTruthy()
    expect(within(items[2]!).getByText('实付：¥0.50')).toBeTruthy()

    // Rows are already sorted by the caller; bars follow the requests scale.
    expect(screen.queryByText(/仅展示实付最高的/)).toBeNull()
    expect(barWidths()).toEqual(['100%', '33%', '44%'])
  })
})
