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

import {
  walletDescription,
  walletKindLabel,
  walletStatusMeta,
} from '@/features/console/wallet-labels'
import type { WalletTransaction } from '@/features/console/types'

import { WalletPage } from './wallet'

const navigationMocks = vi.hoisted(() => ({ assign: vi.fn() }))

vi.mock('@/lib/navigation', () => ({
  assignWindowLocation: navigationMocks.assign,
}))

const ALL_TRANSACTIONS: WalletTransaction[] = [
  {
    id: 'ledger:30',
    kind: 'usage',
    amount_micro: -1_250_000,
    status: 'available',
    reference: 'req-30',
    created_at: '2026-10-24T10:00:00Z',
  },
  {
    id: 'ledger:31',
    kind: 'refund',
    amount_micro: 500_000,
    status: 'available',
    reference: 'req-31',
    created_at: '2026-10-24T09:00:00Z',
  },
  {
    id: 'topup:7',
    kind: 'topup',
    amount_micro: 10_000_000,
    status: 'success',
    reference: 'trade-7',
    money: 10,
    created_at: '2026-10-24T08:00:00Z',
  },
  {
    id: 'topup:8',
    kind: 'topup',
    amount_micro: 5_000_000,
    status: 'pending',
    reference: 'trade-8',
    money: 5,
    created_at: '2026-10-24T07:00:00Z',
  },
  {
    id: 'topup:9',
    kind: 'topup',
    amount_micro: 20_000_000,
    status: 'pending',
    reference: 'trade-9',
    money: 20,
    created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  },
]

let transactionUrls: string[] = []
let alipayPayBodies: Record<string, unknown>[] = []
let alipayStatusUrls: string[] = []
let alipayStatus = 'success'
let topupInfo: Record<string, unknown> = {
  enable_online_topup: false,
  enable_redemption: true,
  pay_methods: [],
  min_topup: 1,
  amount_options: [],
  discount: null,
  topup_link: '',
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function itemsForKind(kind: string | null): WalletTransaction[] {
  if (kind === 'usage') return ALL_TRANSACTIONS.filter((row) => row.kind !== 'topup')
  if (kind === 'topup') return ALL_TRANSACTIONS.filter((row) => row.kind === 'topup')
  return ALL_TRANSACTIONS
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  if (url === '/api/user/alipay/pay' && init?.method === 'POST') {
    alipayPayBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>)
    return jsonResponse({
      message: 'success',
      data: {
        trade_no: 'ALIPAY-test-1',
        pay_url: 'https://openapi.alipay.com/gateway.do?order=1',
        total_amount: '10.00',
      },
    })
  }
  if (url.startsWith('/api/user/alipay/status')) {
    alipayStatusUrls.push(url)
    return jsonResponse({ message: 'success', data: { status: alipayStatus } })
  }
  if (url === '/api/user/amount' && init?.method === 'POST') {
    // The real backend answers gin.H{"message","data"} without the boolean
    // success flag, so the api helper cannot unwrap this as an envelope.
    return jsonResponse({ message: 'success', data: '10' })
  }
  if (url.startsWith('/api/marketplace/wallet/transactions')) {
    transactionUrls.push(url)
    const parsed = new URL(url, 'http://localhost')
    const kind = parsed.searchParams.get('kind')
    const items = itemsForKind(kind)
    return jsonResponse({
      success: true,
      data: {
        page: Number(parsed.searchParams.get('p') ?? 1),
        page_size: Number(parsed.searchParams.get('page_size') ?? 20),
        total: items.length,
        items,
      },
    })
  }
  if (url === '/api/marketplace/wallet') {
    return jsonResponse({
      success: true,
      data: {
        balance_micro: 12_340_000,
        month_spend_micro: -1_250_000,
        month_saved_micro: 300_000,
      },
    })
  }
  if (url === '/api/user/topup/info') {
    return jsonResponse({ success: true, data: topupInfo })
  }
  return jsonResponse({ success: false, message: 'not found' })
})

beforeEach(() => {
  transactionUrls = []
  alipayPayBodies = []
  alipayStatusUrls = []
  alipayStatus = 'success'
  topupInfo = {
    enable_online_topup: false,
    enable_redemption: true,
    pay_methods: [],
    min_topup: 1,
    amount_options: [],
    discount: null,
    topup_link: '',
  }
  sessionStorage.clear()
  navigationMocks.assign.mockClear()
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPage(initialEntry = '/console/wallet') {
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
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('wallet unified transactions table', () => {
  it('renders ledger debits, refunds and top-ups in one table', async () => {
    renderPage()
    expect(await screen.findByText('trade-7')).toBeTruthy()

    expect(document.querySelectorAll('tbody tr')).toHaveLength(5)

    const usageRow = screen.getByText('req-30').closest('tr')
    expect(usageRow?.textContent).toContain('消费')
    expect(usageRow?.textContent).toContain('模型调用扣费')
    expect(usageRow?.textContent).toContain('-¥1.25')
    expect(usageRow?.textContent).toContain('已入账')

    const refundRow = screen.getByText('req-31').closest('tr')
    expect(refundRow?.textContent).toContain('退款')
    expect(refundRow?.textContent).toContain('退款入账')
    expect(refundRow?.textContent).toContain('¥0.50')

    // A top-up shows the paid money in the description and the credited quota
    // in the amount column.
    const paidRow = screen.getByText('trade-7').closest('tr')
    expect(paidRow?.textContent).toContain('充值')
    expect(paidRow?.textContent).toContain('在线充值 · 实付 ¥10.00')
    expect(paidRow?.textContent).toContain('¥10.00')
    expect(paidRow?.textContent).toContain('已到账')

    // Created > 30 minutes ago, pending -> closed
    const closedRow = screen.getByText('trade-8').closest('tr')
    expect(closedRow?.textContent).toContain('已关闭')

    // Created within 30 minutes, pending -> un-paid
    const pendingRow = screen.getByText('trade-9').closest('tr')
    expect(pendingRow?.textContent).toContain('未支付')
  })

  it('filters the stream by the 全部 / 消费 / 充值 tabs', async () => {
    renderPage()
    expect(await screen.findByText('trade-7')).toBeTruthy()
    expect(transactionUrls.some((url) => url.includes('kind=all'))).toBe(true)

    fireEvent.click(screen.getByRole('tab', { name: '消费' }))
    await waitFor(() =>
      expect(transactionUrls.some((url) => url.includes('kind=usage'))).toBe(true),
    )
    await waitFor(() => expect(screen.queryByText('trade-7')).toBeNull())
    expect(screen.getByText('req-30')).toBeTruthy()
    expect(screen.getByText('req-31')).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: '充值' }))
    await waitFor(() =>
      expect(transactionUrls.some((url) => url.includes('kind=topup'))).toBe(true),
    )
    await waitFor(() => expect(screen.queryByText('req-30')).toBeNull())
    expect(screen.getByText('trade-7')).toBeTruthy()
    expect(screen.getByText('trade-8')).toBeTruthy()
    expect(screen.getByText('trade-9')).toBeTruthy()
    expect(screen.getAllByRole('tab', { name: '充值' })[0].getAttribute('aria-selected')).toBe(
      'true',
    )
  })

  it('renders unconfigured notice and no "暂未开放" when online topup is disabled', async () => {
    renderPage()
    expect(await screen.findByText('在线充值未配置，请联系管理员')).toBeTruthy()
    expect(screen.queryByText('在线充值暂未开放')).toBeNull()
    expect(screen.getByText('未配置')).toBeTruthy()
  })

  it('states the billing rules and the credited balance per yuan before the buyer pays', async () => {
    // A ratio of 1 means 1 元 buys 1 元 of balance. formatDiscount would render
    // the same number as the 折 figure "10"; this line must never show that.
    topupInfo = {
      enable_online_topup: false,
      enable_alipay_topup: true,
      alipay_min_topup: 1,
      enable_redemption: true,
      pay_methods: [
        { name: '支付宝', type: 'alipay_direct', color: '#1677FF', min_topup: 1 },
      ],
      min_topup: 1,
      amount_options: [10],
      discount: { '10': 1 },
      topup_link: '',
    }
    renderPage()

    expect(await screen.findByText('每充值 1 元到账 1 元余额。')).toBeTruthy()
    expect(
      screen.getByText('按实际用量扣费，价格以模型广场显示的为准，按输入和输出的 tokens 计算。'),
    ).toBeTruthy()
    expect(
      screen.getByText('调用失败不扣费；扣费前会预先冻结，完成后按实际用量结算。'),
    ).toBeTruthy()
    expect(screen.queryByText(/到账 10 元/)).toBeNull()
  })

  it('submits an Alipay order with the wap client and redirects to the cashier', async () => {
    topupInfo = {
      enable_online_topup: false,
      enable_alipay_topup: true,
      alipay_min_topup: 1,
      enable_redemption: true,
      pay_methods: [
        { name: '支付宝', type: 'alipay_direct', color: '#1677FF', min_topup: 1 },
      ],
      min_topup: 1,
      amount_options: [10],
      discount: null,
      topup_link: '',
    }
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
      matches: true,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      onchange: null,
      dispatchEvent: vi.fn(),
    })))
    renderPage()
    expect(await screen.findByText('支付宝')).toBeTruthy()
    expect(screen.queryByText('在线充值未配置，请联系管理员')).toBeNull()

    await waitFor(() =>
      expect((screen.getByRole('button', { name: '去支付' }) as HTMLButtonElement).disabled).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: '去支付' }))

    await waitFor(() => expect(alipayPayBodies.length).toBe(1))
    expect(alipayPayBodies[0]).toEqual({
      amount: 10,
      payment_method: 'alipay_direct',
      client: 'wap',
    })
    expect(navigationMocks.assign).toHaveBeenCalledWith(
      'https://openapi.alipay.com/gateway.do?order=1',
    )
    expect(sessionStorage.getItem('mp:last-topup')).toContain('"provider":"alipay"')
    expect(sessionStorage.getItem('mp:last-topup')).toContain('"trade_no":"ALIPAY-test-1"')
  })

  it('polls the active Alipay trade query after returning and shows success', async () => {
    sessionStorage.setItem(
      'mp:last-topup',
      JSON.stringify({ trade_no: 'ALIPAY-return-1', provider: 'alipay', at: Date.now() }),
    )
    renderPage('/console/wallet?topup=returning')

    expect(await screen.findByText('充值已到账，余额已更新。')).toBeTruthy()
    expect(alipayStatusUrls.some((url) => url.includes('trade_no=ALIPAY-return-1'))).toBe(true)
    expect(sessionStorage.getItem('mp:last-topup')).toBeNull()
  })

  it('shows the not-credited notice when Alipay says the trade is closed', async () => {
    alipayStatus = 'closed'
    sessionStorage.setItem(
      'mp:last-topup',
      JSON.stringify({ trade_no: 'ALIPAY-return-2', provider: 'alipay', at: Date.now() }),
    )
    renderPage('/console/wallet?topup=returning')

    expect(await screen.findByText('已付款但尚未到账')).toBeTruthy()
    expect(screen.getByText('ALIPAY-return-2')).toBeTruthy()
  })
})

describe('wallet transaction labels', () => {
  it('maps ledger and top-up statuses', () => {
    expect(walletStatusMeta('usage', 'available')).toEqual({
      label: '已入账',
      tone: 'brand',
    })
    expect(walletStatusMeta('usage', 'pending')).toEqual({
      label: '待结算',
      tone: 'neutral',
    })
    expect(walletStatusMeta('refund', 'reversed')).toEqual({
      label: '已冲正',
      tone: 'danger',
    })
    expect(walletStatusMeta('topup', 'success')).toEqual({
      label: '已到账',
      tone: 'brand',
    })
    expect(walletStatusMeta('topup', 'pending')).toEqual({
      label: '未支付',
      tone: 'neutral',
    })
    expect(walletStatusMeta('topup', 'pending', Date.now() - 5 * 60 * 1000)).toEqual({
      label: '未支付',
      tone: 'neutral',
    })
    expect(walletStatusMeta('topup', 'pending', Date.now() - 35 * 60 * 1000)).toEqual({
      label: '已关闭',
      tone: 'neutral',
    })
    expect(walletStatusMeta('topup', 'closed')).toEqual({
      label: '已关闭',
      tone: 'neutral',
    })
    expect(walletStatusMeta('topup', 'failed')).toEqual({
      label: '已关闭',
      tone: 'danger',
    })
    expect(walletStatusMeta('topup', 'expired')).toEqual({
      label: '已关闭',
      tone: 'danger',
    })
    expect(walletStatusMeta('topup', 'unknown-status').label).toBe('未知')
  })

  it('labels kinds and describes paid top-up money', () => {
    expect(walletKindLabel('usage')).toBe('消费')
    expect(walletKindLabel('refund')).toBe('退款')
    expect(walletKindLabel('topup')).toBe('充值')

    expect(
      walletDescription({
        id: 'topup:1',
        kind: 'topup',
        amount_micro: 10_000_000,
        status: 'success',
        reference: 'trade-1',
        money: 10,
        created_at: '2026-10-24T08:00:00Z',
      }),
    ).toBe('在线充值 · 实付 ¥10.00')
    expect(
      walletDescription({
        id: 'ledger:1',
        kind: 'usage',
        amount_micro: -1,
        status: 'available',
        reference: 'req-1',
        created_at: '2026-10-24T08:00:00Z',
      }),
    ).toBe('模型调用扣费')
  })
})
