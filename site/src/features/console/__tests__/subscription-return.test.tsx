import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WalletPage } from '@/app/routes/console/wallet'
import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { SubscriptionReturnWatcher } from '../components/SubscriptionReturnWatcher'
import {
  TOPUP_CONFIRM_POLL_INTERVAL_MS,
  TOPUP_CONFIRM_POLL_MAX_ATTEMPTS,
} from '../components/TopupReturnWatcher'
import type { SubscriptionSelf } from '../subscription'
import {
  LAST_SUBSCRIPTION_STORAGE_KEY,
  rememberPendingSubscription,
} from '../subscription-payment'

const subscriptionReturn = copy.pages.consoleWallet.subscription.return

function subscriptionSelf(ids: number[], planId = 12): SubscriptionSelf {
  return {
    billing_preference: 'subscription_first',
    subscriptions: ids.map((id) => ({
      subscription: {
        id,
        plan_id: planId,
        amount_total: 10_000_000,
        amount_used: 0,
        start_time: 2_500_000_000,
        end_time: 4_000_000_000,
        status: 'active',
      },
    })),
    all_subscriptions: ids.map((id) => ({
      subscription: {
        id,
        plan_id: planId,
        amount_total: 10_000_000,
        amount_used: 0,
        start_time: 2_500_000_000,
        end_time: 4_000_000_000,
        status: 'active',
      },
    })),
  }
}

let topupStatus: 'success' | 'pending'
let selfData: SubscriptionSelf
let topupUrls: string[] = []
let selfUrls: string[] = []

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url.startsWith('/api/user/topup/self')) {
    topupUrls.push(url)
    const keyword = new URL(url, 'http://localhost').searchParams.get('keyword') ?? ''
    const succeeded = topupStatus === 'success'
    return jsonResponse({
      success: true,
      data: {
        page: 1,
        page_size: 20,
        total: succeeded ? 1 : 0,
        items: succeeded
          ? [
              {
                id: 1,
                user_id: 7,
                amount: 0,
                money: 29,
                trade_no: keyword,
                payment_method: 'creem',
                payment_provider: 'creem',
                create_time: 1,
                complete_time: 2,
                status: 'success',
              },
            ]
          : [],
      },
    })
  }
  if (url === '/api/subscription/self') {
    selfUrls.push(url)
    return jsonResponse({ success: true, data: selfData })
  }
  if (url === '/api/subscription/plans') {
    return jsonResponse({ success: true, data: [] })
  }
  if (url === '/api/user/topup/info') {
    return jsonResponse({
      success: true,
      data: {
        enable_online_topup: false,
        enable_redemption: true,
        pay_methods: [],
        min_topup: 1,
        amount_options: [],
        discount: null,
        topup_link: '',
      },
    })
  }
  if (url === '/api/marketplace/wallet') {
    return jsonResponse({
      success: true,
      data: { balance_micro: 0, month_spend_micro: 0, month_saved_micro: 0 },
    })
  }
  if (url.startsWith('/api/marketplace/wallet/transactions')) {
    return jsonResponse({
      success: true,
      data: { page: 1, page_size: 20, total: 0, items: [] },
    })
  }
  if (url === '/api/marketplace/seller/balance') {
    return jsonResponse({
      success: true,
      data: { available_micro: 0, pending_micro: 0, paid_micro: 0, payouts: [] },
    })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  topupStatus = 'success'
  selfData = subscriptionSelf([100])
  topupUrls = []
  selfUrls = []
  sessionStorage.clear()
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

function renderWatcher(topup?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <SubscriptionReturnWatcher topup={topup} />
    </QueryClientProvider>,
  )
  return queryClient
}

async function flushTimer(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('subscription return watcher', () => {
  it('polls the saved order, refreshes subscription and wallet queries, and clears the marker', async () => {
    rememberPendingSubscription({
      provider: 'creem',
      tradeNo: 'sub_ref_creem_1',
      planId: 11,
      baselineIds: [100],
    })
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 } },
    })
    queryClient.setQueryData(['console', 'subscription', 'self'], {})
    queryClient.setQueryData(['console', 'wallet'], {})
    queryClient.setQueryData(['console', 'wallet-transactions'], {})
    render(
      <QueryClientProvider client={queryClient}>
        <SubscriptionReturnWatcher topup="returning" />
      </QueryClientProvider>,
    )

    expect(await screen.findByText(subscriptionReturn.success)).toBeTruthy()
    expect(topupUrls.some((url) => url.includes('keyword=sub_ref_creem_1'))).toBe(true)
    expect(sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY)).toBeNull()
    await waitFor(() =>
      expect(queryClient.getQueryState(['console', 'subscription', 'self'])?.isInvalidated).toBe(
        true,
      ),
    )
    expect(queryClient.getQueryState(['console', 'wallet'])?.isInvalidated).toBe(true)
    expect(
      queryClient.getQueryState(['console', 'wallet-transactions'])?.isInvalidated,
    ).toBe(true)
  })

  it('stays in the confirming state while the order is still pending', async () => {
    topupStatus = 'pending'
    rememberPendingSubscription({
      provider: 'epay',
      tradeNo: 'SUBUSR7NO1',
      planId: 11,
      baselineIds: [100],
    })
    renderWatcher('returning')

    expect(await screen.findByText(subscriptionReturn.confirmingTitle)).toBeTruthy()
    expect(screen.getByText(subscriptionReturn.confirming)).toBeTruthy()
    expect(screen.queryByText(subscriptionReturn.success)).toBeNull()
    expect(sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY)).not.toBeNull()
  })

  it('detects a Stripe purchase by polling /subscription/self for a new active record', async () => {
    selfData = subscriptionSelf([100, 101], 12)
    rememberPendingSubscription({
      provider: 'stripe',
      planId: 12,
      baselineIds: [100],
    })
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 } },
    })
    queryClient.setQueryData(['console', 'subscription', 'self'], {})
    render(
      <QueryClientProvider client={queryClient}>
        <SubscriptionReturnWatcher topup="returning" />
      </QueryClientProvider>,
    )

    expect(await screen.findByText(subscriptionReturn.success)).toBeTruthy()
    expect(selfUrls.length).toBeGreaterThan(0)
    expect(topupUrls).toHaveLength(0)
    expect(sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY)).toBeNull()
    await waitFor(() =>
      expect(queryClient.getQueryState(['console', 'subscription', 'self'])?.isInvalidated).toBe(
        true,
      ),
    )
  })

  it('keeps confirming for a Stripe return when only pre-existing subscriptions are present', async () => {
    selfData = subscriptionSelf([100], 12)
    rememberPendingSubscription({
      provider: 'stripe',
      planId: 12,
      baselineIds: [100],
    })
    renderWatcher('returning')

    expect(await screen.findByText(subscriptionReturn.confirmingTitle)).toBeTruthy()
    expect(selfUrls.length).toBeGreaterThan(0)
    expect(topupUrls).toHaveLength(0)
    expect(screen.queryByText(subscriptionReturn.success)).toBeNull()
  })

  it('stays idle without a pending marker, or without the returning marker', () => {
    rememberPendingSubscription({
      provider: 'epay',
      tradeNo: 'SUBUSR7NO1',
      planId: 11,
      baselineIds: [],
    })
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 } },
    })
    const first = render(
      <QueryClientProvider client={queryClient}>
        <SubscriptionReturnWatcher />
      </QueryClientProvider>,
    )
    expect(first.container.textContent).toBe('')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY)).not.toBeNull()
    first.unmount()

    sessionStorage.clear()
    const second = render(
      <QueryClientProvider client={queryClient}>
        <SubscriptionReturnWatcher topup="returning" />
      </QueryClientProvider>,
    )
    expect(second.container.textContent).toBe('')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('times out with the order reference and lets the user dismiss the notice', async () => {
    vi.useFakeTimers()
    topupStatus = 'pending'
    rememberPendingSubscription({
      provider: 'epay',
      tradeNo: 'SUBUSR7NO1',
      planId: 11,
      baselineIds: [100],
    })
    renderWatcher('returning')
    await flushTimer(0)

    expect(screen.getByText(subscriptionReturn.confirmingTitle)).toBeTruthy()
    for (let attempt = 1; attempt < TOPUP_CONFIRM_POLL_MAX_ATTEMPTS; attempt += 1) {
      await flushTimer(TOPUP_CONFIRM_POLL_INTERVAL_MS)
    }

    expect(screen.getByText(subscriptionReturn.timeoutTitle)).toBeTruthy()
    expect(screen.getByText(/如果已经完成付款/)).toBeTruthy()
    expect(screen.getByText('SUBUSR7NO1')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: subscriptionReturn.dismiss }))
    expect(screen.queryByText(subscriptionReturn.timeoutTitle)).toBeNull()
  })

  it('times out with the no-reference copy for Stripe returns', async () => {
    vi.useFakeTimers()
    rememberPendingSubscription({
      provider: 'stripe',
      planId: 12,
      baselineIds: [100],
    })
    renderWatcher('returning')
    await flushTimer(0)

    for (let attempt = 1; attempt < TOPUP_CONFIRM_POLL_MAX_ATTEMPTS; attempt += 1) {
      await flushTimer(TOPUP_CONFIRM_POLL_INTERVAL_MS)
    }

    expect(screen.getByText(subscriptionReturn.timeoutTitle)).toBeTruthy()
    expect(screen.getByText(subscriptionReturn.timeoutNoRef)).toBeTruthy()
    expect(screen.queryByText(subscriptionReturn.timeout)).toBeNull()
  })
})

describe('wallet route return wiring', () => {
  it('confirms a pending subscription when the console wallet opens with the returning marker', async () => {
    rememberPendingSubscription({
      provider: 'epay',
      tradeNo: 'SUBUSR7NO1',
      planId: 11,
      baselineIds: [100],
    })
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 } },
    })
    const rootRoute = createRootRoute()
    const walletRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/console/wallet',
      component: WalletPage,
    })
    const router = createRouter({
      routeTree: rootRoute.addChildren([walletRoute]),
      history: createMemoryHistory({
        initialEntries: ['/console/wallet?topup=returning'],
      }),
    })
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </QueryClientProvider>,
    )

    expect(await screen.findByText(subscriptionReturn.success)).toBeTruthy()
    expect(topupUrls.some((url) => url.includes('keyword=SUBUSR7NO1'))).toBe(true)
    expect(sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY)).toBeNull()
  })
})
