import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ModelPicker } from '@/features/market/ModelPicker'
import type { SquareModel } from '@/features/market/api'

const perCallModel: SquareModel = {
  model: 'gpt-image-1',
  aliases: ['gpt-image-1'],
  origin_vendor: 'openai',
  vendor: 'openai',
  prices: {},
  listing_count: 1,
  channel_count: 1,
  multiplier_min_milli: 500,
  official_available: true,
  buyer_price_source: 'market',
  per_call_price_micro: 1_000_000,
  capabilities: ['image'],
  generated_at: '2030-01-01T00:00:00Z',
}

const vendors = [
  {
    id: 'openai',
    display_name: 'OpenAI',
    tier: 'official',
    kind: 'official',
    logo_url: '/vendors/openai.svg',
  },
]

function renderPicker(selection: Record<string, string>, onChange = vi.fn()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <ModelPicker
        models={[perCallModel]}
        vendors={vendors}
        selection={selection}
        onChange={onChange}
      />
    </QueryClientProvider>,
  )
  return { onChange }
}

afterEach(cleanup)

describe('ModelPicker per-call models', () => {
  it('shows the per-call price and selects the model', () => {
    const { onChange } = renderPicker({})

    expect(screen.getByText('按次 ¥1.00 / 次')).toBeTruthy()
    expect(screen.getByText('当前最低 ¥1.00 / 次')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: /gpt-image-1/ }))
    expect(onChange).toHaveBeenCalledWith({ 'gpt-image-1': '' })
  })

  it('warns when the cap is below the per-call lowest multiplier', () => {
    renderPicker({ 'gpt-image-1': '0.4' })
    expect(screen.getByText('低于当前最低价，暂无可用供给')).toBeTruthy()
  })

  it('keeps the per-call lowest line without a warning at the lowest multiplier', () => {
    renderPicker({ 'gpt-image-1': '0.5' })
    expect(screen.queryByText('低于当前最低价，暂无可用供给')).toBeNull()
  })
})
