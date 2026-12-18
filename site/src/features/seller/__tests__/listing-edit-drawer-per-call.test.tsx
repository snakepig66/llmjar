import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import { ListingEditDrawer } from '@/features/seller/ListingEditDrawer'
import type {
  ListingUpstreamModelsResult,
  SellerListingDetail,
  SellerListingModelsResponse,
  SellerModelRow,
} from '@/features/seller/api'

const detail: SellerListingDetail = {
  id: 7,
  vendor: 'openai',
  label: '图片渠道',
  models: ['gpt-image-1'],
  multiplier_milli: 500,
  concurrency_limit: 5,
  rpm_limit: 60,
  daily_cap_micro: 0,
  hours: '',
  status: 'live',
  key_fingerprint8: 'img12345',
  created_at: '2026-10-24T10:00:00+08:00',
  verification: null,
  probes: [],
  group: null,
}

const imageRow: SellerModelRow = {
  model: 'gpt-image-1',
  upstream_model: 'gpt-image-1',
  enabled: true,
  auto_disabled: false,
  disabled_reason: '',
  disabled_detail: '',
  disabled_upstream_status: 0,
  disabled_upstream_message: '',
  multiplier_milli: 500,
  effective_multiplier_milli: 400,
  pending_multiplier_milli: 0,
  coefficient_milli: 800,
  origin_vendor: 'openai',
  multiplier_min_milli: 100,
  multiplier_max_milli: 1000,
  official_prices: {},
  buyer_prices: {},
  per_call_price_micro: 2_000_000,
  buyer_per_call_price_micro: 800_000,
}

const modelsResponse: SellerListingModelsResponse = {
  items: [imageRow],
  platform_fee_percent: 7,
  multiplier_min_milli: 100,
  multiplier_max_milli: 1000,
}

const upstreamResponse: ListingUpstreamModelsResult = {
  key_valid: true,
  fail_reason: '',
  upstream_models: [{ upstream: 'gpt-image-2', suggested_model: 'gpt-image-2', priced: true }],
  pool_models: [
    {
      model: 'gpt-image-2',
      vendor: 'openai',
      price: {
        input_micro_per_mtok: 0,
        output_micro_per_mtok: 0,
        cache_read_micro_per_mtok: 0,
        cache_write_micro_per_mtok: 0,
      },
      per_call_price_micro: 3_000_000,
    },
  ],
  coefficients: { 'gpt-image-2': 1000 },
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedRequest {
  method: string
  url: string
  body: Record<string, unknown> | null
}

let recorded: RecordedRequest[] = []

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({ method, url, body })

  if (url === '/api/marketplace/seller/listings/7' && method === 'GET') {
    return jsonResponse({ success: true, data: detail })
  }
  if (url === '/api/marketplace/seller/listings/7/models' && method === 'GET') {
    return jsonResponse({ success: true, data: modelsResponse })
  }
  if (url === '/api/marketplace/seller/listings/7/headers' && method === 'GET') {
    return jsonResponse({
      success: true,
      data: { custom_channel: false, headers: [], can_edit: false },
    })
  }
  if (url === '/api/marketplace/seller/listings/7/caller-blocks' && method === 'GET') {
    return jsonResponse({ success: true, data: { blocks: [] } })
  }
  if (url.startsWith('/api/marketplace/seller/listings/7/reviews') && method === 'GET') {
    return jsonResponse({
      success: true,
      data: { page: 1, page_size: 5, total: 0, items: [] },
    })
  }
  if (url === '/api/marketplace/seller/listings/7/models/upstream' && method === 'POST') {
    return jsonResponse({ success: true, data: upstreamResponse })
  }
  if (url === '/api/marketplace/seller/listings/7/models' && method === 'POST') {
    return jsonResponse({ success: true, data: { added: ['gpt-image-2'], verifying: ['gpt-image-2'] } })
  }
  if (url === '/api/marketplace/seller/listings/7/models/gpt-image-1' && method === 'PUT') {
    return jsonResponse({
      success: true,
      data: {
        model: 'gpt-image-1',
        enabled: true,
        multiplier_milli: (body?.multiplier_milli as number | undefined) ?? 500,
        pending_multiplier_milli: 0,
        auto_disabled: false,
        disabled_reason: '',
      },
    })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  recorded = []
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderDrawer() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ListingEditDrawer listingId={7} onClose={() => {}} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function rendered() {
  await screen.findByText('图片渠道')
  await screen.findAllByText('gpt-image-1')
}

describe('ListingEditDrawer per-call models', () => {
  it('shows the per-call price table and saves only the multiplier', async () => {
    renderDrawer()
    await rendered()

    expect(screen.getByText('价格单位：元 / 次')).toBeTruthy()
    expect(screen.getByText('¥2.00')).toBeTruthy()
    expect(screen.getByText('¥0.80')).toBeTruthy()
    expect(screen.getByText('¥0.744')).toBeTruthy()
    expect(screen.getAllByText('按次').length).toBeGreaterThanOrEqual(2)

    fireEvent.change(screen.getByLabelText('gpt-image-1 的倍率'), {
      target: { value: '0.300' },
    })
    // 0.30x × coefficient 0.8: 2.00 × 0.30 × 0.8 = ¥0.48; net ¥0.4464.
    expect(screen.getByText('¥0.48')).toBeTruthy()
    expect(screen.getByText('¥0.4464')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '保存 gpt-image-1 的修改' }))

    await waitFor(() => {
      const puts = recorded.filter(
        (request) =>
          request.method === 'PUT' &&
          request.url === '/api/marketplace/seller/listings/7/models/gpt-image-1',
      )
      expect(puts).toHaveLength(1)
      expect(puts[0].body).toEqual({ multiplier_milli: 300 })
      expect(Object.keys(puts[0].body ?? {}).sort()).toEqual(['multiplier_milli'])
    })
  })

  it('adds a per-call model without token price fields in the payload', async () => {
    renderDrawer()
    await rendered()

    fireEvent.click(screen.getByRole('button', { name: '添加模型' }))
    const checkbox = await screen.findByRole('checkbox', { name: 'gpt-image-2' })
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: '添加 1 个模型并验证' }))

    await waitFor(() => {
      const posts = recorded.filter(
        (request) =>
          request.method === 'POST' &&
          request.url === '/api/marketplace/seller/listings/7/models',
      )
      expect(posts).toHaveLength(1)
      expect(posts[0].body).toEqual({
        models: [
          { model: 'gpt-image-2', upstream_model: 'gpt-image-2', multiplier_milli: 1000 },
        ],
      })
      const models = (posts[0].body?.models as Record<string, unknown>[]) ?? []
      expect(Object.keys(models[0]).sort()).toEqual([
        'model',
        'multiplier_milli',
        'upstream_model',
      ])
    })
  })
})
