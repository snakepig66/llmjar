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

import { HomePage } from './index'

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
    channel_count: 1,
    buyer_price_source: 'market',
    generated_at: '2030-01-01T00:00:00+08:00',
  },
]

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let statsBody: unknown = { success: false, message: 'unavailable' }
let statsStatus = 503
let liveBody: unknown = { success: false, message: 'unavailable' }
let liveStatus = 503

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url.startsWith('/api/marketplace/stats/public')) {
    return jsonResponse(statsBody, statsStatus)
  }
  if (url.startsWith('/api/marketplace/stats/live')) {
    return jsonResponse(liveBody, liveStatus)
  }
  if (url.startsWith('/api/marketplace/square/models/')) {
    const [item] = squareItems
    return jsonResponse({
      success: true,
      data: {
        ...item,
        multiplier_min_milli: 300,
        multiplier_max_milli: 480,
        channels: [],
      },
    })
  }
  if (url.startsWith('/api/marketplace/square/models')) {
    return jsonResponse({ success: true, data: squareItems })
  }
  return jsonResponse({ success: false, message: 'not found' })
})

beforeEach(() => {
  fetchMock.mockClear()
  statsBody = { success: false, message: 'unavailable' }
  statsStatus = 503
  liveBody = { success: false, message: 'unavailable' }
  liveStatus = 503
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderHome() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  const rootRoute = createRootRoute()
  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/models',
    component: HomePage,
  })
  const dummy = ['/register', '/console', '/share', '/models/$id'].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([homeRoute, ...dummy]),
    history: createMemoryHistory({ initialEntries: ['/models'] }),
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

describe('home page', () => {
  it('hides the live stats strip when the stats request has no data', async () => {
    renderHome()

    expect(await screen.findByText('deepseek-chat')).toBeTruthy()
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/marketplace/stats/public'),
        expect.anything(),
      )
    })

    // §0: no placeholder — the strip simply does not render without data.
    expect(screen.queryByText('可调用模型')).toBeNull()
    expect(screen.queryByText('实时数据接入后显示')).toBeNull()
    expect(screen.queryByText('示例')).toBeNull()
  })

  it('hides the stats strip when stats succeed but nothing is callable', async () => {
    statsBody = {
      success: true,
      data: { models_on_sale: 0, min_multiplier_milli: 0, today_requests: 5, callable_models: 0 },
    }
    statsStatus = 200
    renderHome()

    expect(await screen.findByText('deepseek-chat')).toBeTruthy()
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/marketplace/stats/public'),
        expect.anything(),
      )
    })

    // §0：没有可调用模型时整条隐藏，而不是出「0」这种占位数字。
    expect(screen.queryByText('可调用模型')).toBeNull()
    expect(screen.queryByText('今日调用量')).toBeNull()
  })

  it('shows the stats strip with real numbers once models are callable', async () => {
    statsBody = {
      success: true,
      data: { models_on_sale: 3, min_multiplier_milli: 120, today_requests: 5, callable_models: 9 },
    }
    statsStatus = 200
    renderHome()

    expect(await screen.findByText('可调用模型')).toBeTruthy()
    expect(screen.getByText('今日调用量')).toBeTruthy()
  })

  it('counts the models the platform serves itself when no seller is on sale', async () => {
    // The production case: no seller listing is live, but official channels
    // serve models. The strip must not hide itself behind models_on_sale = 0.
    statsBody = {
      success: true,
      data: { models_on_sale: 0, min_multiplier_milli: 0, today_requests: 2609, callable_models: 7 },
    }
    statsStatus = 200
    renderHome()

    const label = await screen.findByText('可调用模型')
    expect(label.previousElementSibling?.textContent).toBe('7')
    expect(screen.getByText('今日调用量')).toBeTruthy()
  })

  it('falls back to models_on_sale against a backend without callable_models', async () => {
    statsBody = { success: true, data: { models_on_sale: 3, min_multiplier_milli: 120, today_requests: 5 } }
    statsStatus = 200
    renderHome()

    const label = await screen.findByText('可调用模型')
    expect(label.previousElementSibling?.textContent).toBe('3')
  })


  it('shows public realtime relay metrics and anonymized incidents', async () => {
    const nowMinute = Math.floor(Date.now() / 60_000) * 60
    liveBody = {
      success: true,
      data: {
        today_requests: 1234,
        today_tokens: 12_345_678,
        success_rate_milli: 987,
        abnormal_requests: 3,
        series: [{ minute: nowMinute, requests: 12, tokens: 1000, abnormal: 1 }],
        incidents: [
          {
            created_at: nowMinute,
            model: 'deepseek-v4.1-flash-1017',
            kind: 'stream_error',
            use_time_seconds: 8,
          },
        ],
        generated_at: new Date().toISOString(),
      },
    }
    liveStatus = 200
    renderHome()

    expect(await screen.findByText('实时运转')).toBeTruthy()
    expect(screen.getByText('今日 Tokens')).toBeTruthy()
    expect(screen.getByText('今日请求')).toBeTruthy()
    expect(screen.getByText('98.7%')).toBeTruthy()
    expect(screen.getByText('异常播报')).toBeTruthy()
    expect(screen.getByText('上游异常')).toBeTruthy()
    expect(screen.queryByText('secret-user')).toBeNull()
  })

  it('renders the hero CTA and the copyable curl example', async () => {
    renderHome()

    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(
      '同一个 Key，调用全网大模型',
    )
    expect(screen.getByRole('link', { name: '开始使用' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '浏览模型' })).toBeTruthy()

    await waitFor(() => {
      expect(document.querySelector('pre code')?.textContent).toContain('curl "')
    })
  })

  it('renders the vendor logo wall from the vendors present in the square', async () => {
    renderHome()

    expect(await screen.findByTestId('vendor-logo-wall')).toBeTruthy()
    const logo = screen.getByRole('img', { name: 'DeepSeek' })
    expect(logo.getAttribute('src')).toContain('/vendors/deepseek.svg')
  })

  it('expands and collapses a FAQ answer on click', async () => {
    renderHome()
    await screen.findByText('deepseek-chat')

    const question = screen.getByRole('button', { name: '怎么计费？' })
    const answer =
      '按实际输入与输出 tokens 计费，价格统一为 ¥ / 百万 tokens；调用失败不收费。'

    expect(question.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(answer)).toBeNull()

    fireEvent.click(question)
    expect(question.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText(answer)).toBeTruthy()

    fireEvent.click(question)
    expect(question.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText(answer)).toBeNull()
  })

  it('links the buyer and seller CTAs to register and share', async () => {
    renderHome()
    await screen.findByText('deepseek-chat')

    const startHrefs = screen
      .getAllByRole('link', { name: /开始使用/ })
      .map((link) => link.getAttribute('href'))
    expect(startHrefs).toContain('/register')

    const shareHrefs = screen
      .getAllByRole('link', { name: '分享额度' })
      .map((link) => link.getAttribute('href'))
    expect(shareHrefs.length).toBeGreaterThanOrEqual(1)
    expect(shareHrefs.every((href) => href === '/share')).toBe(true)
  })
})
