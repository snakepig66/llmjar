import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { OpsOrdersPage } from '../OpsOrdersPage'

const page = copy.pages.adminOrders

interface OrderFixture {
  id: number
  user_id: number
  amount: number
  money: number
  trade_no: string
  payment_method: string
  payment_provider: string
  create_time: number
  complete_time: number
  status: string
}

function makeOrder(overrides: Partial<OrderFixture> = {}): OrderFixture {
  return {
    id: 1,
    user_id: 7,
    amount: 100,
    money: 9.9,
    trade_no: 'ORDER-PENDING',
    payment_method: 'alipay',
    payment_provider: 'epay',
    create_time: 1_700_000_000,
    complete_time: 0,
    status: 'pending',
    ...overrides,
  }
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

let orders: OrderFixture[] = []
let recorded: RecordedRequest[] = []
let loadError: string | null = null
let completeError: string | null = null

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = (init?.method ?? 'GET').toUpperCase()
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({ method, url, body })

  if (url.startsWith('/api/user/topup/complete') && method === 'POST') {
    if (completeError) {
      return jsonResponse({ success: false, message: completeError }, 400)
    }
    const tradeNo = String(body?.trade_no ?? '')
    orders = orders.map((order) =>
      order.trade_no === tradeNo
        ? { ...order, status: 'success', complete_time: 1_700_000_300 }
        : order,
    )
    return jsonResponse({ success: true, data: null })
  }

  if (url.startsWith('/api/user/topup') && method === 'GET') {
    if (loadError) {
      return jsonResponse({ success: false, message: loadError }, 500)
    }
    const parsed = new URL(url, 'http://localhost')
    const status = parsed.searchParams.get('status') ?? ''
    const keyword = parsed.searchParams.get('keyword') ?? ''
    const pageNo = Number(parsed.searchParams.get('p') ?? '1')
    const pageSize = Number(parsed.searchParams.get('page_size') ?? '20')
    const filtered = orders.filter(
      (order) =>
        (!status || order.status === status) &&
        (!keyword || order.trade_no.includes(keyword)),
    )
    const items = filtered.slice((pageNo - 1) * pageSize, pageNo * pageSize)
    return jsonResponse({
      success: true,
      data: { page: pageNo, page_size: pageSize, total: filtered.length, items },
    })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  orders = []
  recorded = []
  loadError = null
  completeError = null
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
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <OpsOrdersPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('ops orders page', () => {
  it('renders order amount, user, payment method channel, status and both times', async () => {
    orders = [
      makeOrder(),
      makeOrder({
        id: 2,
        user_id: 8,
        amount: 500,
        money: 50,
        trade_no: 'ORDER-SUCCESS',
        payment_method: 'stripe',
        payment_provider: 'stripe',
        create_time: 1_700_000_100,
        complete_time: 1_700_000_200,
        status: 'success',
      }),
    ]
    renderPage()

    const pendingRow = (await screen.findByText('ORDER-PENDING')).closest('tr')
    expect(pendingRow).not.toBeNull()
    expect(within(pendingRow!).getByText('#7')).toBeTruthy()
    expect(within(pendingRow!).getByText('¥9.90')).toBeTruthy()
    expect(within(pendingRow!).getByText('100')).toBeTruthy()
    expect(within(pendingRow!).getByText('支付宝')).toBeTruthy()
    expect(within(pendingRow!).getByText('易支付')).toBeTruthy()
    expect(within(pendingRow!).getByText('待支付')).toBeTruthy()
    expect(within(pendingRow!).getByText('2023-11-15 06:13:20')).toBeTruthy()
    expect(within(pendingRow!).getByText('—')).toBeTruthy()
    expect(
      within(pendingRow!).getByRole('button', { name: '补单订单 ORDER-PENDING' }),
    ).toBeTruthy()

    const successRow = screen.getByText('ORDER-SUCCESS').closest('tr')
    expect(successRow).not.toBeNull()
    expect(within(successRow!).getByText('#8')).toBeTruthy()
    expect(within(successRow!).getByText('¥50.00')).toBeTruthy()
    expect(within(successRow!).getByText('已完成')).toBeTruthy()
    expect(within(successRow!).getAllByText('Stripe')).toHaveLength(2)
    expect(within(successRow!).getByText('2023-11-15 06:15:00')).toBeTruthy()
    expect(within(successRow!).getByText('2023-11-15 06:16:40')).toBeTruthy()
    expect(within(successRow!).queryByRole('button', { name: /补单/ })).toBeNull()
  })

  it('filters by status and order number through the backend query', async () => {
    orders = [
      makeOrder(),
      makeOrder({
        id: 2,
        trade_no: 'ORDER-SUCCESS',
        status: 'success',
        complete_time: 1_700_000_200,
      }),
      makeOrder({
        id: 3,
        trade_no: 'ORDER-FAILED',
        status: 'failed',
        payment_method: 'wxpay',
      }),
    ]
    renderPage()
    await screen.findByText('ORDER-PENDING')

    fireEvent.click(screen.getByRole('radio', { name: '已完成' }))
    await waitFor(() =>
      expect(recorded.some((request) => request.url.includes('status=success'))).toBe(true),
    )
    expect(await screen.findByText('ORDER-SUCCESS')).toBeTruthy()
    expect(screen.queryByText('ORDER-PENDING')).toBeNull()
    expect(screen.queryByText('ORDER-FAILED')).toBeNull()

    fireEvent.change(screen.getByLabelText(page.search.aria), {
      target: { value: 'ORDER-SUCCESS' },
    })
    fireEvent.click(screen.getByRole('button', { name: page.search.submit }))
    await waitFor(() =>
      expect(recorded.some((request) => request.url.includes('keyword=ORDER-SUCCESS'))).toBe(
        true,
      ),
    )
    const lastGet = [...recorded]
      .reverse()
      .find((request) => request.method === 'GET' && request.url.includes('/api/user/topup'))
    expect(lastGet?.url).toContain('status=success')
    expect(lastGet?.url).toContain('p=1')
  })

  it('completes a pending order from the confirm dialog and refreshes the row', async () => {
    orders = [makeOrder()]
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: '补单订单 ORDER-PENDING' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('确定补单 ORDER-PENDING？')).toBeTruthy()
    expect(within(dialog).getByText(/用户 #7 入账支付金额 ¥9\.90/)).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: page.completeDialog.confirm }))
    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'POST')).toMatchObject({
        url: '/api/user/topup/complete',
        body: { trade_no: 'ORDER-PENDING' },
      }),
    )
    expect(await screen.findByText(page.toast.completed)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await waitFor(() =>
      expect(
        within(screen.getByText('ORDER-PENDING').closest('tr')!).getByText('已完成'),
      ).toBeTruthy(),
    )
    expect(
      screen.queryByRole('button', { name: '补单订单 ORDER-PENDING' }),
    ).toBeNull()
  })

  it('keeps the dialog open and shows a mapped toast when completion fails', async () => {
    completeError = 'Order is not pending payment and cannot be completed'
    orders = [makeOrder()]
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: '补单订单 ORDER-PENDING' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: page.completeDialog.confirm }))

    expect(await screen.findByText(page.errors.notPending)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: copy.common.cancel }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(
      screen.getByRole('button', { name: '补单订单 ORDER-PENDING' }),
    ).toBeTruthy()
  })

  it('shows the load error and recovers after retrying', async () => {
    loadError = 'load failed'
    orders = [makeOrder()]
    renderPage()

    expect(await screen.findByText(copy.pages.adminCommon.loadError)).toBeTruthy()
    expect(screen.getByText(copy.pages.adminCommon.errors.generic)).toBeTruthy()

    loadError = null
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))
    expect(await screen.findByText('ORDER-PENDING')).toBeTruthy()
  })

  it('shows the base empty state when there are no orders and a filtered one for a filter miss', async () => {
    renderPage()
    expect(await screen.findByText(page.empty.title)).toBeTruthy()

    cleanup()
    orders = [makeOrder({ id: 2, trade_no: 'ORDER-SUCCESS', status: 'success' })]
    renderPage()
    await screen.findByText('ORDER-SUCCESS')

    fireEvent.click(screen.getByRole('radio', { name: '待支付' }))
    expect(await screen.findByText(page.empty.filteredTitle)).toBeTruthy()
    expect(screen.getByText(page.empty.filteredReason)).toBeTruthy()
  })

  it('requests the next page and renders its orders', async () => {
    orders = Array.from({ length: 25 }, (_, index) =>
      makeOrder({
        id: index + 1,
        trade_no: `ORDER-${index + 1}`,
        status: 'success',
        complete_time: 1_700_000_200,
      }),
    )
    renderPage()
    await screen.findByText('ORDER-1')

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText('ORDER-21')).toBeTruthy()
    expect(screen.getByText('ORDER-25')).toBeTruthy()
    expect(
      recorded.some(
        (request) =>
          request.method === 'GET' &&
          request.url.includes('/api/user/topup') &&
          request.url.includes('p=2'),
      ),
    ).toBe(true)
    expect(screen.getByText('第 2 / 2 页 · 共 25 条')).toBeTruthy()
  })
})
