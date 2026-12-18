import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import { NewListingPage } from '../new'

const unlistedPool = {
  matched: false,
  trust: 'unlisted',
  kind: '',
  vendor_name: '',
  endpoints: [],
  badge_text: '未收录地址 · 需人工审核',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const zeroPrice = {
  input_micro_per_mtok: 0,
  output_micro_per_mtok: 0,
  cache_read_micro_per_mtok: 0,
  cache_write_micro_per_mtok: 0,
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  if (url.startsWith('/api/marketplace/seller/vendors')) {
    return jsonResponse({ success: true, data: [] })
  }
  if (url.startsWith('/api/marketplace/seller/common-addresses')) {
    return jsonResponse({ success: true, data: [] })
  }
  if (url.startsWith('/api/marketplace/seller/groups')) {
    return jsonResponse({ success: true, data: [] })
  }
  if (url.startsWith('/api/marketplace/status')) {
    return jsonResponse({
      success: true,
      data: { enabled: true, version: 'test', platform_fee_percent: 7 },
    })
  }
  if (url === '/api/marketplace/seller/listings' && init?.method === 'POST') {
    return jsonResponse({ success: true, data: { id: 91, status: 'draft' } })
  }
  if (url.startsWith('/api/marketplace/seller/listings') && init?.method !== 'POST') {
    return jsonResponse({ success: true, data: [] })
  }
  if (url.startsWith('/api/marketplace/seller/listings/probe')) {
    return jsonResponse({
      success: true,
      data: {
        ok: true,
        models: ['gpt-image-1'],
        verified_models: ['gpt-image-1'],
        coefficients: { 'gpt-image-1': 500 },
        missing_models: [],
        latency_ms: 120,
        prompt_cache: false,
        balance_micro: 10_000_000,
        key_valid: true,
        fail_reason: '',
        trust_pool: unlistedPool,
        upstream_models: [
          { upstream: 'gpt-image-1', suggested_model: 'gpt-image-1', priced: true },
        ],
        pool_models: [
          {
            model: 'gpt-image-1',
            vendor: 'openai',
            price: zeroPrice,
            per_call_price_micro: 2_000_000,
          },
        ],
      },
    })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  const rootRoute = createRootRoute()
  const newRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/seller/listings/new',
    component: NewListingPage,
  })
  const dummy = ['/seller', '/seller/listings', '/seller/listings/$id'].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([newRoute, ...dummy]),
    history: createMemoryHistory({ initialEntries: ['/seller/listings/new'] }),
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('new listing page: per-call image model', () => {
  it('selects a per-call image model, previews its per-call price and saves no token fields', async () => {
    renderPage()

    fireEvent.change(await screen.findByLabelText('上游地址'), {
      target: { value: 'https://api.openai.com' },
    })
    fireEvent.change(screen.getByLabelText('上游 API Key'), {
      target: { value: 'sk-image-1234567890' },
    })

    const checkbox = await screen.findByRole(
      'checkbox',
      { name: 'gpt-image-1' },
      { timeout: 4000 },
    )
    expect((checkbox as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText(/基准价：按次 ¥2\.00 \/ 次/)).toBeTruthy()
    // 0.80x × channel coefficient 0.5: 2.00 × 0.80 × 0.5 = ¥0.80 per image.
    expect(screen.getByTestId('derived-gpt-image-1').textContent).toContain('¥0.80')

    const publish = screen.getByRole('button', { name: '通过的先上架' })
    await waitFor(() => expect(publish).toHaveProperty('disabled', false), { timeout: 4000 })
    fireEvent.click(publish)

    await waitFor(() => {
      const calls = fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url) === '/api/marketplace/seller/listings' && init?.method === 'POST',
      )
      expect(calls).toHaveLength(1)
      const body = JSON.parse(String(calls[0][1]?.body)) as Record<string, unknown>
      expect(body.models).toEqual(['gpt-image-1'])
      expect(body.custom_base_url).toBe('https://api.openai.com')
      expect(body.vendor_id).toBe('')
      expect(body.model_configs).toEqual([
        { model: 'gpt-image-1', upstream_model: 'gpt-image-1', multiplier_milli: 800 },
      ])
      const configs = body.model_configs as Record<string, unknown>[]
      expect(Object.keys(configs[0]).sort()).toEqual([
        'model',
        'multiplier_milli',
        'upstream_model',
      ])
    })
  })
})
