import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouteComponent,
} from '@tanstack/react-router'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Route as UsageLogsRoute } from '@/app/routes/usage-logs'
import { Route as WalletRoute } from '@/app/routes/wallet'
import { copy } from '@/copy'

import { TopupReturnWatcher } from '../components/TopupReturnWatcher'
import { LAST_TOPUP_STORAGE_KEY } from '../topup'

const topupReturn = copy.pages.consoleWallet.topupReturn

let alipayStatus: 'success' | 'pending' | 'closed' = 'success'
let topupStatus = 'success'
let alipayUrls: string[] = []
let topupUrls: string[] = []

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url.startsWith('/api/user/alipay/status')) {
    alipayUrls.push(url)
    return jsonResponse({
      message: 'success',
      data: { status: alipayStatus },
    })
  }
  if (url.startsWith('/api/user/topup/self')) {
    topupUrls.push(url)
    const keyword = new URL(url, 'http://localhost').searchParams.get('keyword') ?? ''
    return jsonResponse({
      success: true,
      data: {
        page: 1,
        page_size: 20,
        total: 1,
        items: [
          {
            id: 1,
            user_id: 7,
            amount: 10_000_000,
            money: 10,
            trade_no: keyword,
            payment_method: 'waffo',
            payment_provider: 'waffo',
            create_time: 1,
            complete_time: 2,
            status: topupStatus,
          },
        ],
      },
    })
  }
  return jsonResponse({ success: false, message: 'not found' })
})

beforeEach(() => {
  alipayStatus = 'success'
  topupStatus = 'success'
  alipayUrls = []
  topupUrls = []
  sessionStorage.clear()
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderWatcher(topup?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <TopupReturnWatcher topup={topup} />
    </QueryClientProvider>,
  )
}

function remember(tradeNo: string, provider: string) {
  sessionStorage.setItem(
    LAST_TOPUP_STORAGE_KEY,
    JSON.stringify({ trade_no: tradeNo, provider, at: Date.now() }),
  )
}

describe('topup return watcher', () => {
  it('polls the saved order for a Creem return and clears the stored trade number', async () => {
    remember('ref_creem_1', 'creem')
    renderWatcher('returning')

    expect(await screen.findByText(topupReturn.success)).toBeTruthy()
    expect(topupUrls.some((url) => url.includes('keyword=ref_creem_1'))).toBe(true)
    expect(alipayUrls).toHaveLength(0)
    expect(sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)).toBeNull()
  })

  it('polls the saved order for Waffo and Waffo Pancake returns', async () => {
    remember('WAFFO-1', 'waffo')
    const first = renderWatcher('returning')
    expect(await screen.findByText(topupReturn.success)).toBeTruthy()
    expect(topupUrls.some((url) => url.includes('keyword=WAFFO-1'))).toBe(true)
    first.unmount()

    topupUrls = []
    remember('WAFFO_PANCAKE-1', 'waffo_pancake')
    renderWatcher('returning')
    expect(await screen.findByText(topupReturn.success)).toBeTruthy()
    expect(topupUrls.some((url) => url.includes('keyword=WAFFO_PANCAKE-1'))).toBe(true)
    expect(sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)).toBeNull()
  })

  it('keeps the Alipay active trade query path for an Alipay return', async () => {
    remember('ALIPAY-1', 'alipay')
    renderWatcher('returning')

    expect(await screen.findByText(topupReturn.success)).toBeTruthy()
    expect(alipayUrls.some((url) => url.includes('trade_no=ALIPAY-1'))).toBe(true)
    expect(topupUrls).toHaveLength(0)
    expect(sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)).toBeNull()
  })

  it('shows the not-credited notice when Alipay reports a closed trade', async () => {
    alipayStatus = 'closed'
    remember('ALIPAY-closed', 'alipay')
    renderWatcher('returning')

    expect(await screen.findByText(topupReturn.timeoutTitle)).toBeTruthy()
    expect(screen.getByText('ALIPAY-closed')).toBeTruthy()
  })

  it('stays idle without a remembered order number (Stripe return)', () => {
    const { container } = renderWatcher('returning')
    expect(container.textContent).toBe('')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not poll when the return marker is absent, even with a saved order', () => {
    remember('ref_creem_1', 'creem')
    const { container } = renderWatcher()
    expect(container.textContent).toBe('')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)).not.toBeNull()
  })
})

type FileRouteLike = { options: { component?: RouteComponent } }

function shellComponent(route: unknown): RouteComponent {
  const component = (route as FileRouteLike).options.component
  if (!component) throw new Error('shell route has no component')
  return component
}

/**
 * Mount one legacy redirect shell next to a dummy /console/wallet target and
 * return the router so the final location and search can be asserted.
 */
async function renderRedirect(route: unknown, from: string) {
  const rootRoute = createRootRoute()
  const shellRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: from,
    component: shellComponent(route),
  })
  const walletTarget = createRoute({
    getParentRoute: () => rootRoute,
    path: '/console/wallet',
    validateSearch: (search: Record<string, unknown>) => search,
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([shellRoute, walletTarget]),
    history: createMemoryHistory({ initialEntries: [from] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

describe('payment return redirects', () => {
  it('forwards the legacy /usage-logs return URL to the wallet with the returning marker', async () => {
    const router = await renderRedirect(UsageLogsRoute, '/usage-logs')
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/console/wallet')
    })
    expect(router.state.location.search).toEqual({ page: 1, topup: 'returning' })
  })

  it('forwards the legacy /wallet return URL to the console wallet with the returning marker', async () => {
    const router = await renderRedirect(WalletRoute, '/wallet')
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/console/wallet')
    })
    expect(router.state.location.search).toEqual({ page: 1, topup: 'returning' })
  })
})
