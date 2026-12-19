import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { ToastProvider } from '@/ui'

import { MyAdsPage } from '../MyAdsPage'
import type {
  AdOrder,
  AdOrderStatus,
  AdPage,
  AdSlotKey,
  AdSlotOverview,
  AdSlotSaleConfig,
  AdSlotView,
} from '../ad-slots'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    className,
    onClick,
  }: {
    to: string
    children: React.ReactNode
    className?: string
    onClick?: () => void
  }) => (
    <a href={to} className={className} onClick={onClick}>
      {children}
    </a>
  ),
}))

const page = copy.pages.consoleAds
const errors = page.errors
const validation = page.validation
const shared = copy.pages.consoleShared

const SALE: AdSlotSaleConfig = {
  enabled: true,
  image_price_micro_per_day: 2_000_000,
  text_price_micro_per_day: 1_000_000,
  min_days: 1,
  max_days: 10,
}

function makeSlot(slotKey: AdSlotKey, overrides: Partial<AdSlotView> = {}): AdSlotView {
  const kind = slotKey.startsWith('image') ? 'image' : 'text'
  return {
    slot_key: slotKey,
    kind,
    rentable: true,
    available: true,
    reason: '',
    price_per_day_micro: kind === 'image' ? 2_000_000 : 1_000_000,
    active_order: null,
    pending_order: null,
    ...overrides,
  }
}

function makeSlots(): AdSlotView[] {
  return [
    makeSlot('image_1'),
    makeSlot('image_2', { rentable: false, available: false, reason: 'not_rentable' }),
    makeSlot('image_3', { rentable: false, available: false, reason: 'not_rentable' }),
    makeSlot('text_1'),
    makeSlot('text_2', { rentable: false, available: false, reason: 'not_rentable' }),
    makeSlot('text_3', { rentable: false, available: false, reason: 'not_rentable' }),
  ]
}

function makeOverview(overrides: Partial<AdSlotOverview> = {}): AdSlotOverview {
  return { sale: SALE, slots: makeSlots(), ...overrides }
}

function makeOrder(overrides: Partial<AdOrder> = {}): AdOrder {
  return {
    id: 12,
    user_id: 7,
    slot_key: 'image_1',
    kind: 'image',
    days: 3,
    price_per_day_micro: 2_000_000,
    total_micro: 6_000_000,
    status: 'pending_review',
    image_url: 'https://cdn.example.com/a.png',
    target_url: '/models',
    text: '',
    reject_reason: '',
    starts_at: 0,
    expires_at: 0,
    reviewed_by: 0,
    reviewed_at: 0,
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
    ...overrides,
  }
}

function pendingOverview(order: AdOrder): AdSlotOverview {
  return makeOverview({
    slots: makeSlots().map((slot) =>
      slot.slot_key === order.slot_key
        ? {
            ...slot,
            available: false,
            reason: 'pending' as const,
            pending_order: {
              id: order.id,
              slot_key: order.slot_key,
              kind: order.kind,
              status: order.status,
              days: order.days,
              price_per_day_micro: order.price_per_day_micro,
              total_micro: order.total_micro,
              starts_at: order.starts_at,
              expires_at: order.expires_at,
              created_at: order.created_at,
            },
          }
        : slot,
    ),
  })
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedCall {
  method: string
  url: string
  body: Record<string, unknown> | null
}

interface ErrorResponse {
  status: number
  body: Record<string, unknown>
}

let overview: AdSlotOverview = makeOverview()
let orders: AdOrder[] = []
let calls: RecordedCall[] = []
let nextOrderId = 100
let overviewError = false
let ordersError = false
let createError: ErrorResponse | null = null
let editError: ErrorResponse | null = null
let cancelError: ErrorResponse | null = null
let overviewGate: Promise<void> | null = null

function markSlotPending(slotKey: AdSlotKey, order: AdOrder) {
  overview = {
    ...overview,
    slots: overview.slots.map((slot) =>
      slot.slot_key === slotKey
        ? {
            ...slot,
            available: false,
            reason: 'pending' as const,
            pending_order: {
              id: order.id,
              slot_key: order.slot_key,
              kind: order.kind,
              status: order.status,
              days: order.days,
              price_per_day_micro: order.price_per_day_micro,
              total_micro: order.total_micro,
              starts_at: order.starts_at,
              expires_at: order.expires_at,
              created_at: order.created_at,
            },
          }
        : slot,
    ),
  }
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = (init?.method ?? 'GET').toUpperCase()
  const parsed = new URL(url, 'http://localhost')
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  calls.push({ method, url, body })

  if (method === 'GET' && parsed.pathname === '/api/user/ad-slots') {
    if (overviewGate) await overviewGate
    if (overviewError) {
      return jsonResponse({ success: false, message: 'Failed to load ad slots' }, 500)
    }
    return jsonResponse({ success: true, data: overview })
  }

  if (method === 'GET' && parsed.pathname === '/api/user/ad-slots/orders') {
    if (ordersError) {
      return jsonResponse({ success: false, message: 'Failed to load ad orders' }, 500)
    }
    const status = parsed.searchParams.get('status') ?? ''
    const pageNo = Number(parsed.searchParams.get('page') ?? '1')
    const pageSize = Number(parsed.searchParams.get('page_size') ?? '10')
    const filtered = status ? orders.filter((order) => order.status === status) : orders
    const data: AdPage<AdOrder> = {
      page: pageNo,
      page_size: pageSize,
      total: filtered.length,
      items: filtered.slice((pageNo - 1) * pageSize, pageNo * pageSize),
    }
    return jsonResponse({ success: true, data })
  }

  if (method === 'POST' && parsed.pathname === '/api/user/ad-slots/orders') {
    if (createError) return jsonResponse(createError.body, createError.status)
    const slotKey = String(body?.slot_key ?? 'image_1') as AdSlotKey
    const days = Number(body?.days ?? 1)
    const kind = slotKey.startsWith('image') ? 'image' : 'text'
    const price = kind === 'image' ? SALE.image_price_micro_per_day : SALE.text_price_micro_per_day
    const order = makeOrder({
      id: nextOrderId,
      slot_key: slotKey,
      kind,
      days,
      price_per_day_micro: price,
      total_micro: price * days,
      status: 'pending_review',
      image_url: typeof body?.image_url === 'string' ? body.image_url : '',
      target_url: String(body?.target_url ?? ''),
      text: typeof body?.text === 'string' ? body.text : '',
      created_at: 1_700_100_000,
      updated_at: 1_700_100_000,
    })
    nextOrderId += 1
    orders = [order, ...orders]
    markSlotPending(slotKey, order)
    return jsonResponse({ success: true, data: order })
  }

  const materialsMatch = /^\/api\/user\/ad-slots\/orders\/(\d+)\/materials$/.exec(
    parsed.pathname,
  )
  if (method === 'PUT' && materialsMatch) {
    if (editError) return jsonResponse(editError.body, editError.status)
    const id = Number(materialsMatch[1])
    let updated: AdOrder | null = null
    orders = orders.map((order) => {
      if (order.id !== id) return order
      updated = {
        ...order,
        image_url: typeof body?.image_url === 'string' ? body.image_url : '',
        target_url: String(body?.target_url ?? ''),
        text: typeof body?.text === 'string' ? body.text : '',
      }
      return updated
    })
    return jsonResponse({ success: true, data: updated })
  }

  const cancelMatch = /^\/api\/user\/ad-slots\/orders\/(\d+)\/cancel$/.exec(parsed.pathname)
  if (method === 'POST' && cancelMatch) {
    if (cancelError) return jsonResponse(cancelError.body, cancelError.status)
    const id = Number(cancelMatch[1])
    const found = orders.find((order) => order.id === id)
    if (!found) return jsonResponse({ success: false, message: 'not found' }, 404)
    const updated: AdOrder = { ...found, status: 'cancelled' as AdOrderStatus }
    orders = orders.map((order) => (order.id === id ? updated : order))
    overview = {
      ...overview,
      slots: overview.slots.map((slot) =>
        slot.slot_key === updated.slot_key && slot.rentable && overview.sale.enabled
          ? { ...slot, available: true, reason: '', pending_order: null }
          : slot,
      ),
    }
    return jsonResponse({ success: true, data: updated })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function callsTo(method: string, pathname: string): RecordedCall[] {
  return calls.filter(
    (call) =>
      call.method === method && new URL(call.url, 'http://localhost').pathname === pathname,
  )
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MyAdsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function openRentDrawer(): Promise<HTMLElement> {
  renderPage()
  const heading = await screen.findByRole('heading', { name: page.slot.image(1) })
  expect(heading).toBeTruthy()
  fireEvent.click(
    screen.getByRole('button', { name: page.slot.rentLabel(page.slot.image(1)) }),
  )
  return screen.findByRole('dialog')
}

function rowFor(orderId: number): HTMLElement {
  const cell = screen.getByText(`#${orderId}`)
  const row = cell.closest('tr')
  if (!row) throw new Error(`row for order ${orderId} not found`)
  return row
}

beforeEach(() => {
  overview = makeOverview()
  orders = []
  calls = []
  nextOrderId = 100
  overviewError = false
  ordersError = false
  createError = null
  editError = null
  cancelError = null
  overviewGate = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('MyAdsPage', () => {
  it('shows the loading skeleton until the slot overview resolves', async () => {
    let resolveGate: () => void = () => {}
    overviewGate = new Promise<void>((resolve) => {
      resolveGate = resolve
    })
    renderPage()
    await waitFor(() => {
      expect(document.querySelector('[aria-busy="true"]')).toBeTruthy()
    })
    resolveGate()
    expect(
      await screen.findByRole('heading', { name: page.slot.image(1) }),
    ).toBeTruthy()
  })

  it('shows the sale-disabled notice, disables rent buttons and renders the empty orders state', async () => {
    overview = makeOverview({
      sale: { ...SALE, enabled: false },
      slots: makeSlots().map((slot) => ({
        ...slot,
        available: false,
        reason: slot.rentable ? 'sale_disabled' : 'not_rentable',
      })),
    })
    renderPage()

    expect(await screen.findByText(page.saleDisabled.title)).toBeTruthy()
    expect(screen.getByText(page.saleDisabled.body)).toBeTruthy()
    const button = screen.getByRole('button', {
      name: page.slot.rentLabel(page.slot.image(1)),
    }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(await screen.findByText(page.empty.orders.title)).toBeTruthy()
    expect(screen.getByText(page.empty.orders.reason)).toBeTruthy()
  })

  it('localizes an overview load failure and recovers on retry', async () => {
    overviewError = true
    renderPage()

    expect(await screen.findByText(shared.errorTitle)).toBeTruthy()
    expect(screen.getByText(errors.loadSlots)).toBeTruthy()
    overviewError = false
    fireEvent.click(screen.getByRole('button', { name: shared.retry }))
    expect(
      await screen.findByRole('heading', { name: page.slot.image(1) }),
    ).toBeTruthy()
  })

  it('localizes an orders load failure and recovers on retry without hiding the slots', async () => {
    ordersError = true
    renderPage()

    expect(await screen.findByRole('heading', { name: page.slot.image(1) })).toBeTruthy()
    expect(await screen.findByText(errors.loadOrders)).toBeTruthy()
    ordersError = false
    fireEvent.click(screen.getByRole('button', { name: shared.retry }))
    expect(await screen.findByText(page.empty.orders.title)).toBeTruthy()
  })

  it('lets the buyer pick a slot, see the exact total and submit an image order', async () => {
    const dialog = await openRentDrawer()
    expect(
      screen.getByText(
        page.saleSummary(
          formatYuan(2_000_000),
          formatYuan(1_000_000),
          1,
          10,
        ),
      ),
    ).toBeTruthy()

    const slotSelect = within(dialog).getByLabelText(page.order.slot) as HTMLSelectElement
    expect(slotSelect.value).toBe('image_1')
    expect(Array.from(slotSelect.options).map((option) => option.value)).toEqual([
      'image_1',
      'text_1',
    ])

    const daysInput = within(dialog).getByLabelText(page.order.days)
    expect((daysInput as HTMLInputElement).value).toBe('1')
    fireEvent.change(daysInput, { target: { value: '3' } })

    expect(within(dialog).getByText(formatYuan(6_000_000))).toBeTruthy()
    expect(
      within(dialog).getByText(page.order.totalHint(3, formatYuan(2_000_000))),
    ).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText(page.order.imageUrl), {
      target: { value: ' https://cdn.example.com/ad.png ' },
    })
    fireEvent.change(within(dialog).getByLabelText(page.order.targetUrl), {
      target: { value: ' /models ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: page.order.submit }))

    await waitFor(() => {
      expect(callsTo('POST', '/api/user/ad-slots/orders')).toHaveLength(1)
    })
    expect(callsTo('POST', '/api/user/ad-slots/orders')[0]?.body).toEqual({
      slot_key: 'image_1',
      days: 3,
      image_url: 'https://cdn.example.com/ad.png',
      target_url: '/models',
    })
    expect(await screen.findByText(page.toast.created)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // The new pending order appears after the orders (and overview) refresh.
    expect(await screen.findByText('#100')).toBeTruthy()
    await waitFor(() => {
      expect(callsTo('GET', '/api/user/ad-slots').length).toBeGreaterThanOrEqual(2)
      expect(callsTo('GET', '/api/user/ad-slots/orders').length).toBeGreaterThanOrEqual(2)
    })
    expect(
      screen.getByRole('button', { name: page.slot.rentLabel(page.slot.image(1)) }),
    ).toHaveProperty('disabled', true)
  })

  it('blocks out-of-range days and unsafe images before posting', async () => {
    const dialog = await openRentDrawer()
    fireEvent.change(within(dialog).getByLabelText(page.order.days), {
      target: { value: '0' },
    })
    fireEvent.change(within(dialog).getByLabelText(page.order.imageUrl), {
      target: { value: 'javascript:alert(1)' },
    })
    fireEvent.change(within(dialog).getByLabelText(page.order.targetUrl), {
      target: { value: '/models' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: page.order.submit }))

    expect(
      await within(dialog).findByText(validation.daysRange(1, 10)),
    ).toBeTruthy()
    expect(within(dialog).getByText(validation.imageUrlInvalid)).toBeTruthy()
    expect(callsTo('POST', '/api/user/ad-slots/orders')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText(page.order.days), {
      target: { value: '11' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: page.order.submit }))
    expect(
      await within(dialog).findByText(validation.daysRange(1, 10)),
    ).toBeTruthy()
    expect(callsTo('POST', '/api/user/ad-slots/orders')).toHaveLength(0)
  })

  it('maps 402 insufficient balance to a top-up notice with a wallet link', async () => {
    createError = {
      status: 402,
      body: { success: false, message: 'Insufficient balance', code: 'insufficient_balance' },
    }
    const dialog = await openRentDrawer()
    fireEvent.change(within(dialog).getByLabelText(page.order.imageUrl), {
      target: { value: 'https://cdn.example.com/ad.png' },
    })
    fireEvent.change(within(dialog).getByLabelText(page.order.targetUrl), {
      target: { value: '/models' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: page.order.submit }))

    expect(await within(dialog).findByText(page.order.insufficientBody)).toBeTruthy()
    expect(
      screen.getAllByText(errors.insufficientBalance).length,
    ).toBeGreaterThanOrEqual(1)
    const walletLink = within(dialog).getByRole('link', { name: page.order.goWallet })
    expect(walletLink.getAttribute('href')).toBe('/console/wallet')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(callsTo('POST', '/api/user/ad-slots/orders')).toHaveLength(1)
  })

  it('edits a pending order creative, persists it and refreshes the orders list', async () => {
    const order = makeOrder()
    orders = [order]
    overview = pendingOverview(order)
    renderPage()
    await screen.findByText('#12')
    const row = rowFor(12)
    fireEvent.click(within(row).getByRole('button', { name: page.actions.editMaterials }))
    const dialog = await screen.findByRole('dialog')

    const imageInput = within(dialog).getByLabelText(page.order.imageUrl) as HTMLInputElement
    expect(imageInput.value).toBe('https://cdn.example.com/a.png')
    expect(
      (within(dialog).getByLabelText(page.order.targetUrl) as HTMLInputElement).value,
    ).toBe('/models')

    fireEvent.change(within(dialog).getByLabelText(page.order.targetUrl), {
      target: { value: 'https://example.com/new-target' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: page.edit.submit }))

    await waitFor(() => {
      expect(callsTo('PUT', '/api/user/ad-slots/orders/12/materials')).toHaveLength(1)
    })
    expect(callsTo('PUT', '/api/user/ad-slots/orders/12/materials')[0]?.body).toEqual({
      image_url: 'https://cdn.example.com/a.png',
      target_url: 'https://example.com/new-target',
    })
    expect(await screen.findByText(page.toast.materialsSaved)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('https://example.com/new-target')).toBeTruthy()
  })

  it('cancels a pending order only after confirmation and refreshes the slot', async () => {
    const order = makeOrder()
    orders = [order]
    overview = pendingOverview(order)
    renderPage()
    await screen.findByText('#12')
    fireEvent.click(
      within(rowFor(12)).getByRole('button', { name: page.actions.cancel }),
    )

    expect(await screen.findByText(page.cancel.title(12))).toBeTruthy()
    expect(
      screen.getByText(page.cancel.description(formatYuan(6_000_000))),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: page.cancel.confirm }))

    await waitFor(() => {
      expect(callsTo('POST', '/api/user/ad-slots/orders/12/cancel')).toHaveLength(1)
    })
    expect(await screen.findByText(page.cancel.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByText(page.cancel.title(12))).toBeNull())
    const cancelledRow = await waitFor(() => rowFor(12))
    expect(within(cancelledRow).getByText(page.status.cancelled)).toBeTruthy()
    expect(within(cancelledRow).getByText(page.orderMeta.refunded)).toBeTruthy()
    await waitFor(() => {
      expect(
        (
          screen.getByRole('button', {
            name: page.slot.rentLabel(page.slot.image(1)),
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false)
    })
  })

  it('filters by status, shows rejected reasons and paginates orders', async () => {
    const activeExpiresAt = Math.floor(Date.now() / 1000) + 3 * 86_400 + 3_600
    const active = makeOrder({
      id: 30,
      status: 'active',
      reject_reason: '',
      starts_at: 1_700_000_000,
      expires_at: activeExpiresAt,
    })
    const rejected = Array.from({ length: 11 }, (_, index) =>
      makeOrder({
        id: 31 + index,
        status: 'rejected',
        reject_reason: '素材不合规',
        image_url: 'https://cdn.example.com/r.png',
      }),
    )
    orders = [active, ...rejected]
    renderPage()

    const activeRow = await waitFor(() => rowFor(30))
    expect(within(activeRow).getByText(page.status.active)).toBeTruthy()
    expect(activeRow.textContent).toMatch(/剩余约 \d+ 天/)
    expect(activeRow.textContent).toContain('—')

    fireEvent.click(screen.getByRole('radio', { name: page.status.rejected }))
    await waitFor(() => {
      const requests = callsTo('GET', '/api/user/ad-slots/orders')
      const last = requests.at(-1)
      expect(last?.url).toContain('status=rejected')
      expect(last?.url).toContain('page=1')
      expect(last?.url).toContain('page_size=10')
    })
    expect(await screen.findByText('#31')).toBeTruthy()
    expect(screen.queryByText('#30')).toBeNull()
    const rejectedRow = rowFor(31)
    expect(within(rejectedRow).getByText(page.status.rejected)).toBeTruthy()
    expect(
      within(rejectedRow).getByText(page.orderMeta.rejectReason('素材不合规')),
    ).toBeTruthy()
    expect(within(rejectedRow).getByText(page.orderMeta.refunded)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('#41')).toBeTruthy()
    await waitFor(() => {
      const last = callsTo('GET', '/api/user/ad-slots/orders').at(-1)
      expect(last?.url).toContain('page=2')
    })
  })
})
