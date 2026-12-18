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

import { ModelDetailPage } from '../$id'

const page = copy.pages.modelDetail.reviews
const shared = copy.pages.reviews
const channelColumns = copy.pages.modelDetail.channels.columns

function detail(overrides: Record<string, unknown> = {}) {
  return {
    model: 'deepseek-flash',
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
    listing_count: 3,
    channel_count: 2,
    buyer_price_source: 'market',
    generated_at: '2030-01-01T00:00:00+08:00',
    capabilities: ['text', 'reasoning'],
    multiplier_min_milli: 300,
    multiplier_max_milli: 600,
    rating_avg: 4.5,
    rating_count: 2,
    channels: [
      {
        channel_slug: 'deepseek',
        name: 'DeepSeek',
        kind: 'official',
        verified: true,
        coefficient_milli: 1000,
        differences: {},
        listing_count: 2,
        min_multiplier_milli: 300,
        max_multiplier_milli: 600,
        rating_avg: 4,
        rating_count: 1,
      },
      {
        channel_slug: 'volcengine-ark-coding-plan',
        name: '火山方舟 Coding Plan',
        kind: 'plan',
        verified: false,
        coefficient_milli: 800,
        differences: {},
        listing_count: 1,
        min_multiplier_milli: 500,
        max_multiplier_milli: 500,
        rating_avg: 0,
        rating_count: 0,
      },
    ],
    ...overrides,
  }
}

function publicReview(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    model: 'deepseek-flash',
    rating: 5,
    content: `公开评价 ${id}`,
    images: [],
    buyer_code: `7f3a9c2${id}`,
    buyer_name: '匿名买家',
    created_at: '2026-10-25T09:00:00+08:00',
    updated_at: '2026-10-25T09:00:00+08:00',
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let currentDetail = detail()
let reviewTotal = 2
let reviewItems: ReturnType<typeof publicReview>[] = []

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  const parsed = new URL(url, 'http://localhost')
  if (parsed.pathname.endsWith('/reviews')) {
    return jsonResponse({
      success: true,
      data: { page: 1, page_size: 5, total: reviewTotal, items: reviewItems },
    })
  }
  if (parsed.pathname === '/api/marketplace/square/models/deepseek-flash') {
    return jsonResponse({ success: true, data: currentDetail })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  currentDetail = detail()
  reviewTotal = 2
  reviewItems = [
    publicReview(1, { content: '回答稳定', buyer_code: '7f3a9c21', rating: 5 }),
    publicReview(2, {
      content: '延迟低',
      buyer_code: 'abcdef12',
      rating: 4,
      created_at: '2026-10-24T08:00:00+08:00',
    }),
  ]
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
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/models/$id',
    component: ModelDetailPage,
  })
  const dummy = ['/models', '/console', '/login', '/docs', '/seller'].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([detailRoute, ...dummy]),
    history: createMemoryHistory({ initialEntries: ['/models/deepseek-flash'] }),
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('model detail ratings and reviews', () => {
  it('shows the model rating, per-channel rating and the public review list', async () => {
    renderPage()

    expect(await screen.findByText('买家评价')).toBeTruthy()
    expect(await screen.findByText('回答稳定')).toBeTruthy()

    // 模型总评分（两位小数 + 数量）
    expect(
      screen.getByRole('img', { name: shared.ratingSummaryAria('4.50', 2) }),
    ).toBeTruthy()
    // 渠道评分：DeepSeek 有 1 条，火山方舟没有可见评价
    expect(
      screen.getByRole('img', { name: shared.ratingSummaryAria('4.00', 1) }),
    ).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: channelColumns.rating })).toBeTruthy()

    // 公开评价列表：匿名买家、评分、内容、时间
    expect(screen.getByText('延迟低')).toBeTruthy()
    expect(screen.getAllByText(shared.anonymousBuyer)).toHaveLength(2)
    expect(screen.getByText(page.buyerCode('7f3a9c21'))).toBeTruthy()
    expect(screen.getByText(page.buyerCode('abcdef12'))).toBeTruthy()
    expect(screen.getByRole('img', { name: shared.ratingAria('5.00') })).toBeTruthy()
    expect(screen.getByRole('img', { name: shared.ratingAria('4.00') })).toBeTruthy()
    expect(screen.getByText('2026-10-25 09:00:00')).toBeTruthy()
    expect(screen.getByText('2026-10-24 08:00:00')).toBeTruthy()
    expect(screen.getByText(page.count(2))).toBeTruthy()
  })

  it('hides rating badges and shows the review empty state when there are no visible reviews', async () => {
    currentDetail = detail({
      rating_avg: 0,
      rating_count: 0,
      channels: detail().channels.map((channel) => ({
        ...channel,
        rating_avg: 0,
        rating_count: 0,
      })),
    })
    reviewTotal = 0
    reviewItems = []
    renderPage()

    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.emptyReason)).toBeTruthy()
    expect(screen.queryAllByRole('img', { name: /评分/ })).toEqual([])
    // 渠道评分列仍渲染，但没有评价时显示占位符
    expect(screen.getByRole('columnheader', { name: channelColumns.rating })).toBeTruthy()
  })
})
