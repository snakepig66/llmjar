import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WalletPage } from '@/app/routes/console/wallet'
import { SubscriptionSection } from '@/features/console/components/SubscriptionSection'
import type {
  SubscriptionPlanRecord,
  SubscriptionSelf,
  UserSubscriptionRecord,
} from '@/features/console/subscription'
import { ToastProvider } from '@/ui'

const PLANS: SubscriptionPlanRecord[] = [
  {
    plan: {
      id: 11,
      title: '月享套餐',
      subtitle: '适合日常轻量调用',
      price_amount: 29,
      currency: 'USD',
      duration_unit: 'month',
      duration_value: 1,
      custom_seconds: 0,
      allow_balance_pay: true,
      allow_wallet_overflow: true,
      max_purchase_per_user: 2,
      upgrade_group: 'vip',
      total_amount: 50_000_000,
      quota_reset_period: 'monthly',
      quota_reset_custom_seconds: 0,
    },
  },
  {
    plan: {
      id: 12,
      title: '年享套餐',
      price_amount: 299,
      currency: 'USD',
      duration_unit: 'year',
      duration_value: 1,
      allow_balance_pay: true,
      allow_wallet_overflow: false,
      max_purchase_per_user: 0,
      total_amount: 0,
      quota_reset_period: 'never',
    },
  },
  {
    plan: {
      id: 13,
      title: '仅在线支付套餐',
      price_amount: 9.9,
      duration_unit: 'day',
      duration_value: 7,
      allow_balance_pay: false,
      allow_wallet_overflow: true,
      max_purchase_per_user: 0,
      total_amount: 5_000_000,
      quota_reset_period: 'daily',
    },
  },
]

const ACTIVE_SUBSCRIPTION: UserSubscriptionRecord = {
  subscription: {
    id: 101,
    plan_id: 11,
    amount_total: 50_000_000,
    amount_used: 12_500_000,
    start_time: 2_498_000_000,
    end_time: 2_500_000_000,
    status: 'active',
    next_reset_time: 2_500_010_000,
    upgrade_group: 'vip',
    allow_wallet_overflow: true,
  },
}

const EXPIRED_SUBSCRIPTION: UserSubscriptionRecord = {
  subscription: {
    id: 100,
    plan_id: 11,
    amount_total: 50_000_000,
    amount_used: 50_000_000,
    start_time: 998_000_000,
    end_time: 1_000_000_000,
    status: 'active',
    allow_wallet_overflow: true,
  },
}

const SELF: SubscriptionSelf = {
  billing_preference: 'subscription_first',
  subscriptions: [ACTIVE_SUBSCRIPTION],
  all_subscriptions: [ACTIVE_SUBSCRIPTION, EXPIRED_SUBSCRIPTION],
}

interface RecordedCall {
  url: string
  method: string
  body: unknown
}

type MockResult = { status?: number; body: unknown }

let calls: RecordedCall[] = []
let requestCounts: { plans: number; self: number }
let plans: SubscriptionPlanRecord[]
let selfData: SubscriptionSelf
let plansError: string | null
let selfError: string | null
let hold: Promise<void> | null
let payResult: (body: unknown) => MockResult
let preferenceResult: (body: unknown) => MockResult

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : null
  calls.push({ url, method, body })

  if (url === '/api/subscription/plans') {
    requestCounts.plans += 1
    if (hold) await hold
    if (plansError) return jsonResponse({ success: false, message: plansError }, 500)
    return jsonResponse({ success: true, data: plans })
  }
  if (url === '/api/subscription/self') {
    requestCounts.self += 1
    if (hold) await hold
    if (selfError) return jsonResponse({ success: false, message: selfError }, 500)
    return jsonResponse({ success: true, data: selfData })
  }
  if (url === '/api/subscription/balance/pay' && method === 'POST') {
    const result = payResult(body)
    return jsonResponse(result.body, result.status ?? 200)
  }
  if (url === '/api/subscription/self/preference' && method === 'PUT') {
    const result = preferenceResult(body)
    return jsonResponse(result.body, result.status ?? 200)
  }
  // Endpoints the wallet page itself loads, for the route wiring test below.
  if (url === '/api/marketplace/wallet') {
    return jsonResponse({
      success: true,
      data: {
        balance_micro: 12_340_000,
        month_spend_micro: -1_250_000,
        month_saved_micro: 0,
      },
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
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  calls = []
  requestCounts = { plans: 0, self: 0 }
  plans = PLANS
  selfData = SELF
  plansError = null
  selfError = null
  hold = null
  payResult = () => ({ body: { success: true, data: null } })
  preferenceResult = (body) => ({
    body: {
      success: true,
      data: { billing_preference: (body as { billing_preference?: string })?.billing_preference },
    },
  })
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SubscriptionSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function renderWalletPage() {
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
    history: createMemoryHistory({ initialEntries: ['/console/wallet'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('wallet page wiring', () => {
  it('renders the subscription section between the top-up panels and the flow table', async () => {
    renderWalletPage()

    expect(await screen.findByRole('heading', { name: '订阅套餐' })).toBeTruthy()
    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()
    expect(screen.getByText('我的订阅')).toBeTruthy()
    expect(await screen.findByText('¥12.34')).toBeTruthy()
    expect(screen.getByRole('tab', { name: '全部' })).toBeTruthy()
  })
})

describe('wallet subscription section', () => {
  it('shows the loading state for both queries until they resolve', async () => {
    const gate = deferred()
    hold = gate.promise
    renderSection()

    expect(screen.getAllByRole('status', { name: '正在加载' })).toHaveLength(2)

    gate.resolve()
    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()
    expect(screen.queryByRole('status', { name: '正在加载' })).toBeNull()
  })

  it('shows plan price, quota, period, reset, group and purchase rules from backend fields', async () => {
    renderSection()

    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()
    expect(screen.getByText('适合日常轻量调用')).toBeTruthy()
    expect(screen.getByText('¥29.00')).toBeTruthy()
    expect(screen.getAllByText('额度：¥50.00').length).toBeGreaterThan(0)
    expect(screen.getAllByText('周期：1 个月').length).toBeGreaterThan(0)
    expect(screen.getAllByText('额度重置：每月').length).toBeGreaterThan(0)
    expect(screen.getByText('升级分组：vip')).toBeTruthy()

    // The user already bought the monthly plan twice, hitting its limit of 2.
    expect(screen.getByText('每人限购 2 次（已购 2 次）')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: '已达限购 月享套餐' }) as HTMLButtonElement).disabled,
    ).toBe(true)

    // Annual plan: zero quota means unlimited; no wallet fallback; no limit.
    expect(screen.getByText('¥299.00')).toBeTruthy()
    expect(screen.getByText('额度：不限额度')).toBeTruthy()
    expect(screen.getByText('周期：1 年')).toBeTruthy()
    expect(screen.getByText('额度重置：不自动重置')).toBeTruthy()
    expect(screen.getByText('额度用完后不能使用钱包余额')).toBeTruthy()
    expect(screen.getByText('¥9.90')).toBeTruthy()
    expect(screen.getByText('周期：7 天')).toBeTruthy()

    // Balance purchase is unavailable for the online-payment-only plan.
    expect(screen.getByText('该套餐不支持余额购买')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: '用余额购买 仅在线支付套餐' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
  })

  it('shows active and expired subscriptions with expiry, remaining quota and progress', async () => {
    renderSection()

    expect(await screen.findByText('我的订阅')).toBeTruthy()
    expect(screen.getByText('生效中 1 个')).toBeTruthy()

    // Price/quota totals are quota units rendered through formatYuan.
    expect(screen.getByText('剩余额度：¥37.50')).toBeTruthy()
    expect(screen.getByText('已用 ¥12.50 / 总额 ¥50.00')).toBeTruthy()
    expect(screen.getByText('到期时间：2049-03-22 12:26:40')).toBeTruthy()
    expect(screen.getByText('下次重置：2049-03-22 15:13:20')).toBeTruthy()

    const progress = screen.getByRole('progressbar', {
      name: '月享套餐 额度使用情况',
    })
    expect(progress.getAttribute('aria-valuenow')).toBe('25')
    expect(progress.getAttribute('aria-valuemin')).toBe('0')
    expect(progress.getAttribute('aria-valuemax')).toBe('100')

    // all_subscriptions also carries an ended one: shown as expired with end time.
    expect(screen.getByText('已过期')).toBeTruthy()
    expect(screen.getByText('结束时间：2001-09-09 09:46:40')).toBeTruthy()
  })

  it('shows the empty state and preference warning when no plans are returned', async () => {
    plans = []
    selfData = {
      billing_preference: 'subscription_first',
      subscriptions: [],
      all_subscriptions: [],
    }
    renderSection()

    expect(await screen.findByText('暂无可用套餐')).toBeTruthy()
    expect(screen.getByText('管理员尚未上架订阅套餐，或支付相关功能尚未开启。')).toBeTruthy()
    expect(screen.getByText('当前没有生效中的订阅。')).toBeTruthy()
    expect(
      screen.getByText('当前没有生效中的订阅：优先使用订阅额度，将无法扣到订阅额度。'),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: /用余额购买/ })).toBeNull()
  })

  it('shows an error block with retry for each failed query and recovers after refetch', async () => {
    plansError = '订阅服务暂时不可用'
    selfError = '订阅服务暂时不可用'
    renderSection()

    expect(await screen.findAllByText('订阅服务暂时不可用')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '重试' })).toHaveLength(2)

    plansError = null
    selfError = null
    for (const retry of screen.getAllByRole('button', { name: '重试' })) {
      fireEvent.click(retry)
    }

    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()
    expect(await screen.findByText('我的订阅')).toBeTruthy()
    expect(screen.queryByText('订阅服务暂时不可用')).toBeNull()
  })

  it('buys a plan with balance after confirmation and refreshes the subscriptions', async () => {
    payResult = () => {
      const next: UserSubscriptionRecord = {
        subscription: {
          id: 102,
          plan_id: 12,
          amount_total: 0,
          amount_used: 0,
          start_time: 2_500_001_000,
          end_time: 2_531_537_000,
          status: 'active',
          allow_wallet_overflow: false,
        },
      }
      selfData = {
        billing_preference: 'subscription_first',
        subscriptions: [ACTIVE_SUBSCRIPTION, next],
        all_subscriptions: [...SELF.all_subscriptions, next],
      }
      return { body: { success: true, data: null } }
    }
    renderSection()
    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '用余额购买 年享套餐' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('用余额购买套餐')).toBeTruthy()

    const requestsBefore = requestCounts.self
    fireEvent.click(within(dialog).getByRole('button', { name: '确认购买' }))

    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === 'POST' && call.url === '/api/subscription/balance/pay',
        ),
      ).toBe(true),
    )
    expect(
      calls.find(
        (call) => call.method === 'POST' && call.url === '/api/subscription/balance/pay',
      )?.body,
    ).toEqual({ plan_id: 12 })

    expect(await screen.findByText('购买成功，订阅已生效')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(requestCounts.self).toBeGreaterThan(requestsBefore))
    expect(await screen.findByText('生效中 2 个')).toBeTruthy()
  })

  it('keeps the purchase dialog open with a Chinese error when balance is insufficient', async () => {
    payResult = () => ({ body: { success: false, message: 'Insufficient balance' } })
    renderSection()
    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '用余额购买 年享套餐' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '确认购买' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(within(dialog).getByText('余额不足，请先充值后再购买。')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText('购买成功，订阅已生效')).toBeNull()
    expect(requestCounts.self).toBe(1)
  })

  it('updates the billing preference and reverts it when saving fails', async () => {
    renderSection()
    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()

    const select = screen.getByRole('combobox', { name: '计费偏好' }) as HTMLSelectElement
    expect(select.value).toBe('subscription_first')

    fireEvent.change(select, { target: { value: 'wallet_first' } })
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === 'PUT' && call.url === '/api/subscription/self/preference',
        ),
      ).toBe(true),
    )
    expect(
      calls.find(
        (call) =>
          call.method === 'PUT' && call.url === '/api/subscription/self/preference',
      )?.body,
    ).toEqual({ billing_preference: 'wallet_first' })
    expect(await screen.findByText('计费偏好已更新')).toBeTruthy()
    expect(select.value).toBe('wallet_first')
    expect(
      screen.getByText('优先扣钱包余额，余额不足时改用订阅额度。'),
    ).toBeTruthy()

    preferenceResult = () => ({
      status: 500,
      body: { success: false, message: '偏好保存失败' },
    })
    fireEvent.change(select, { target: { value: 'wallet_only' } })

    expect(await screen.findByText('计费偏好保存失败，请稍后重试。')).toBeTruthy()
    expect(select.value).toBe('wallet_first')
    expect(screen.getByText('优先扣钱包余额，余额不足时改用订阅额度。')).toBeTruthy()
  })
})
