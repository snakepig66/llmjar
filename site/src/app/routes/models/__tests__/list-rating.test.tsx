import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { ModelsPage } from '../index'

const shared = copy.pages.reviews

const squareItems = [
  {
    model: 'deepseek-chat',
    origin_vendor: 'deepseek',
    vendor: 'deepseek',
    prices: {
      flat: {
        input_micro_per_mtok: 2_000_000,
        output_micro_per_mtok: 8_000_000,
        cache_read_micro_per_mtok: 0,
        cache_write_micro_per_mtok: 0,
      },
    },
    listing_count: 2,
    channel_count: 2,
    official_available: true,
    capabilities: ['text', 'tools'],
    buyer_price_source: 'market',
    generated_at: '2030-01-01T00:00:00+08:00',
    rating_avg: 4.25,
    rating_count: 2,
  },
  {
    model: 'glm-4-plus',
    origin_vendor: 'zhipu',
    vendor: 'zhipu',
    prices: {
      flat: {
        input_micro_per_mtok: 3_000_000,
        output_micro_per_mtok: 12_000_000,
        cache_read_micro_per_mtok: 0,
        cache_write_micro_per_mtok: 0,
      },
    },
    listing_count: 1,
    channel_count: 1,
    official_available: false,
    capabilities: ['text'],
    buyer_price_source: 'market',
    generated_at: '2030-01-01T00:00:00+08:00',
    rating_avg: 0,
    rating_count: 0,
  },
]

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url.startsWith('/api/marketplace/square/models')) {
    return jsonResponse({ success: true, data: squareItems })
  }
  if (url.startsWith('/api/marketplace/vendors')) {
    return jsonResponse({ success: true, data: [] })
  }
  return jsonResponse({ success: false, message: 'not found' })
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
  const modelsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/models',
    validateSearch: (search: Record<string, unknown>) => search,
    component: ModelsPage,
  })
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/models/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([modelsRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: ['/models'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('model list rating badges', () => {
  it('shows a rating badge only on cards that have visible reviews', async () => {
    renderPage()

    expect(await screen.findByText('deepseek-chat')).toBeTruthy()
    expect(
      screen.getByRole('img', { name: shared.ratingSummaryAria('4.25', 2) }),
    ).toBeTruthy()
    expect(screen.getByText('4.25')).toBeTruthy()
    expect(screen.getByText(new RegExp(shared.reviewCount(2)))).toBeTruthy()

    // glm-4-plus has rating_count 0 → no badge anywhere.
    expect(screen.getAllByRole('img', { name: /评分/ })).toHaveLength(1)
    expect(screen.queryByRole('img', { name: shared.ratingSummaryAria('0.00', 0) })).toBeNull()
  })
})
