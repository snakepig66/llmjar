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

import { copy } from '@/copy'

import { AppShell } from './AppShell'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

let publicSidebarAds: unknown = { images: [], texts: [], manual_expires: {}, rentable: [] }

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url.includes('/api/sidebar-ads')) {
    return jsonResponse({ success: true, data: publicSidebarAds })
  }
  if (url.includes('/api/marketplace/stats/live')) {
    return jsonResponse({
      success: true,
      data: {
        today_requests: 120,
        today_tokens: 50000,
        success_rate_milli: 999,
        abnormal_requests: 0,
        series: [],
        incidents: [],
        generated_at: new Date().toISOString(),
      },
    })
  }
  if (url.includes('/api/marketplace/square/models')) {
    return jsonResponse({
      success: true,
      data: [
        {
          model: 'deepseek-chat',
          origin_vendor: 'deepseek',
          vendor: 'deepseek',
          prices: { flat: { input_micro_per_mtok: 1_400_000, output_micro_per_mtok: 2_800_000, cache_read_micro_per_mtok: 0, cache_write_micro_per_mtok: 0 } },
          listing_count: 2,
          channel_count: 1,
          buyer_price_source: 'market',
          generated_at: '2030-01-01T00:00:00+08:00',
        },
      ],
    })
  }
  return jsonResponse({ success: false })
})

function renderShell(initialPath = '/models') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <AppShell>
        <div>shell-child</div>
      </AppShell>
    ),
  })
  const routes = ['/', '/plaza', '/models', '/playground', '/leaderboard', '/docs', '/share', '/notices', '/login', '/register', '/agreement', '/privacy', '/console', '/console/keys'].map(
    (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  )
  const modelDetail = createRoute({
    getParentRoute: () => rootRoute,
    path: '/models/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([...routes, modelDetail]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })

  const result = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { ...result, router }
}

describe('AppShell and CommandPalette', () => {
  beforeEach(() => {
    localStorage.clear()
    publicSidebarAds = { images: [], texts: [], manual_expires: {}, rentable: [] }
    fetchMock.mockClear()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('marks active public navigation item with aria-current="page" and opens Cmd+K palette', async () => {
    renderShell('/models')

    const activeLink = await screen.findByRole('link', { name: '模型市场' })
    expect(activeLink.getAttribute('aria-current')).toBe('page')

    const searchBtns = screen.getAllByRole('button', { name: /打开全局搜索/ })
    fireEvent.click(searchBtns[0])

    const input = await screen.findByRole('searchbox', { name: '搜索模型或功能' })
    fireEvent.change(input, { target: { value: 'deepseek' } })

    await waitFor(() => {
      expect(screen.getByText('deepseek-chat')).toBeTruthy()
    })
  })

  it('shows both the model plaza and market entries and switches between them', async () => {
    const { router } = renderShell('/models')

    const plazaLink = await screen.findByRole('link', { name: '模型广场' })
    const marketLink = screen.getByRole('link', { name: '模型市场' })
    expect(plazaLink.getAttribute('aria-current')).toBeNull()
    expect(marketLink.getAttribute('aria-current')).toBe('page')

    fireEvent.click(plazaLink)
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ official: true })
    })
    expect(plazaLink.getAttribute('aria-current')).toBe('page')
    expect(marketLink.getAttribute('aria-current')).toBeNull()

    fireEvent.click(marketLink)
    await waitFor(() => {
      expect(router.state.location.search).toEqual({})
    })
    expect(marketLink.getAttribute('aria-current')).toBe('page')
    expect(plazaLink.getAttribute('aria-current')).toBeNull()
  })

  it('exposes a Playground entry in the site navigation and marks it active', async () => {
    const { router } = renderShell('/models')

    const playgroundLink = await screen.findByRole('link', { name: 'Playground' })
    expect(playgroundLink.getAttribute('aria-current')).toBeNull()

    fireEvent.click(playgroundLink)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/playground')
    })
    expect(playgroundLink.getAttribute('aria-current')).toBe('page')
  })

  it('exposes a Notices entry in the site navigation and marks it active', async () => {
    const { router } = renderShell('/models')

    const noticesLink = await screen.findByRole('link', { name: '公告' })
    expect(noticesLink.getAttribute('aria-current')).toBeNull()

    fireEvent.click(noticesLink)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/notices')
    })
    expect(noticesLink.getAttribute('aria-current')).toBe('page')
  })

  it('drops public header and marketing footer on console routes', async () => {
    renderShell('/console/keys')

    expect(await screen.findByText('shell-child')).toBeTruthy()
    expect(screen.queryByRole('navigation', { name: '主导航' })).toBeNull()
    expect(screen.queryByRole('link', { name: '用户协议' })).toBeNull()
  })

  it('shows the public sidebar ads rail on public pages when ads are configured', async () => {
    publicSidebarAds = {
      images: [{ image: '/ads/banner.png', url: 'https://example.com/promo' }],
      texts: [{ text: '限时优惠', url: '/models' }],
      manual_expires: {},
      rentable: [],
    }
    renderShell('/models')

    const region = await screen.findByRole('region', { name: copy.ads.region })
    const external = region.querySelector('a[href="https://example.com/promo"]')
    expect(external).not.toBeNull()
    expect(external?.getAttribute('target')).toBe('_blank')
    expect(external?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(external?.querySelector('img')?.getAttribute('src')).toBe('/ads/banner.png')
    expect(screen.getByText('限时优惠')).toBeTruthy()
  })
})
