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
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import { ToastProvider } from '@/ui'
import {
  adSlotTitle,
  type AdOrder,
  type AdOrderStatus,
  type AdPage,
  type AdSlotKey,
  type AdSlotSaleConfig,
  type AdSlotView,
} from '@/features/ads/ad-slots'

import { AdSlotsPage } from '../AdSlotsPage'
import type { AdOrderAdminView, AdSlotAdminStats } from '../ad-slots-api'

const page = copy.pages.adminAdSlots
const config = page.config
const validation = config.validation
const errors = page.errors
const drawer = page.drawer
const readme = copy.pages.adminCommon

const SALE: AdSlotSaleConfig = {
  enabled: true,
  image_price_micro_per_day: 2_000_000,
  text_price_micro_per_day: 1_000_000,
  min_days: 1,
  max_days: 10,
}

const WINDOW_END = 1_700_100_000

function makeStats(days: number): AdSlotAdminStats {
  return {
    days,
    window_start: WINDOW_END - days * 86_400,
    window_end: WINDOW_END,
    new_orders: days,
    active_orders: 2,
    pending_orders: 1,
    income_total_micro: 5_000_000,
    impressions: 1_234,
    clicks: 56,
  }
}

function makeSlot(slotKey: AdSlotKey, overrides: Partial<AdSlotView> = {}): AdSlotView {
  const kind = slotKey.startsWith('image') ? 'image' : 'text'
  return {
    slot_key: slotKey,
    kind,
    rentable: true,
    available: false,
    reason: 'not_rentable',
    price_per_day_micro: kind === 'image' ? 2_000_000 : 1_000_000,
    active_order: null,
    pending_order: null,
    ...overrides,
  }
}

function makeSlots(): AdSlotView[] {
  return [
    makeSlot('image_1', {
      available: false,
      reason: 'pending',
      pending_order: {
        id: 12,
        slot_key: 'image_1',
        kind: 'image',
        status: 'pending_review',
        days: 3,
        price_per_day_micro: 2_000_000,
        total_micro: 6_000_000,
        starts_at: 0,
        expires_at: 0,
        created_at: 1_700_000_000,
        user_id: 7,
        username: 'alice',
      },
    }),
    makeSlot('image_2'),
    makeSlot('image_3'),
    makeSlot('text_1', {
      available: false,
      reason: 'occupied',
      active_order: {
        id: 13,
        slot_key: 'text_1',
        kind: 'text',
        status: 'active',
        days: 2,
        price_per_day_micro: 1_000_000,
        total_micro: 2_000_000,
        starts_at: 1_700_000_000,
        expires_at: 1_700_300_000,
        created_at: 1_700_000_000,
        user_id: 8,
        username: 'bob',
      },
    }),
    makeSlot('text_2'),
    makeSlot('text_3'),
  ]
}

function makeAdminOrder(overrides: Partial<AdOrderAdminView> = {}): AdOrderAdminView {
  const base: AdOrder = {
    id: 12,
    user_id: 7,
    slot_key: 'image_1',
    kind: 'image',
    days: 3,
    price_per_day_micro: 2_000_000,
    total_micro: 6_000_000,
    status: 'pending_review',
    image_url: 'https://cdn.example.com/a.png',
    target_url: 'https://example.com/landing',
    text: '',
    reject_reason: '',
    starts_at: 0,
    expires_at: 0,
    reviewed_by: 0,
    reviewed_at: 0,
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
  }
  return { ...base, username: 'alice', ...overrides }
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

let sale: AdSlotSaleConfig = SALE
let slots: AdSlotView[] = makeSlots()
let orders: AdOrderAdminView[] = []
let calls: RecordedCall[] = []
let statusError: string | null = null
let ordersError: string | null = null
let saveError: string | null = null
let actionError: string | null = null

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

  if (method === 'GET' && parsed.pathname === '/api/admin/ad-slots/status') {
    if (statusError) return jsonResponse({ success: false, message: statusError }, 500)
    const days = Number(parsed.searchParams.get('days') ?? '14')
    return jsonResponse({
      success: true,
      data: { sale, slots, stats: makeStats(days) },
    })
  }

  if (method === 'PUT' && parsed.pathname === '/api/admin/ad-slots/config') {
    if (saveError) return jsonResponse({ success: false, message: saveError }, 400)
    sale = {
      enabled: Boolean(body?.enabled),
      image_price_micro_per_day: Number(body?.image_price_micro_per_day),
      text_price_micro_per_day: Number(body?.text_price_micro_per_day),
      min_days: Number(body?.min_days),
      max_days: Number(body?.max_days),
    }
    slots = slots.map((slot) => ({
      ...slot,
      price_per_day_micro:
        slot.kind === 'image'
          ? sale.image_price_micro_per_day
          : sale.text_price_micro_per_day,
    }))
    return jsonResponse({ success: true, data: sale })
  }

  if (method === 'GET' && parsed.pathname === '/api/admin/ad-slots/orders') {
    if (ordersError) return jsonResponse({ success: false, message: ordersError }, 500)
    const status = parsed.searchParams.get('status') ?? ''
    const pageNo = Number(parsed.searchParams.get('page') ?? '1')
    const pageSize = Number(parsed.searchParams.get('page_size') ?? '20')
    const filtered = status ? orders.filter((order) => order.status === status) : orders
    const data: AdPage<AdOrderAdminView> = {
      page: pageNo,
      page_size: pageSize,
      total: filtered.length,
      items: filtered.slice((pageNo - 1) * pageSize, pageNo * pageSize),
    }
    return jsonResponse({ success: true, data })
  }

  const actionMatch = /^\/api\/admin\/ad-slots\/orders\/(\d+)\/(approve|reject)$/.exec(
    parsed.pathname,
  )
  if (method === 'POST' && actionMatch) {
    if (actionError) return jsonResponse({ success: false, message: actionError }, 400)
    const id = Number(actionMatch[1])
    const action = actionMatch[2]
    let updated: AdOrderAdminView | null = null
    orders = orders.map((order) => {
      if (order.id !== id) return order
      if (action === 'approve') {
        updated = {
          ...order,
          status: 'active' as AdOrderStatus,
          starts_at: 1_700_200_000,
          expires_at: 1_700_200_000 + order.days * 86_400,
          reviewed_by: 1,
          reviewed_at: 1_700_200_000,
          reject_reason: '',
        }
      } else {
        updated = {
          ...order,
          status: 'rejected' as AdOrderStatus,
          reviewed_by: 1,
          reviewed_at: 1_700_200_000,
          reject_reason: typeof body?.note === 'string' ? body.note : '',
        }
      }
      return updated
    })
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
        <AdSlotsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function statText(label: string): string {
  const labelNode = screen.getByText(label)
  return labelNode.parentElement?.textContent ?? ''
}

function rowFor(orderId: number): HTMLElement {
  const cell = screen.getByText(`#${orderId}`)
  const row = cell.closest('tr')
  if (!row) throw new Error(`row for order ${orderId} not found`)
  return row
}

async function openReview(orderId = 12): Promise<HTMLElement> {
  renderPage()
  await screen.findByRole('heading', { name: page.sections.overview })
  await screen.findByText(`#${orderId}`)
  const row = rowFor(orderId)
  const pending = within(row).queryByRole('button', { name: page.orders.review })
  fireEvent.click(
    pending ?? within(row).getByRole('button', { name: page.orders.view }),
  )
  return screen.findByRole('dialog')
}

beforeEach(() => {
  sale = SALE
  slots = makeSlots()
  orders = [
    makeAdminOrder(),
    makeAdminOrder({
      id: 13,
      user_id: 8,
      username: 'bob',
      slot_key: 'text_1',
      kind: 'text',
      days: 2,
      price_per_day_micro: 1_000_000,
      total_micro: 2_000_000,
      status: 'active',
      image_url: '',
      target_url: '/models',
      text: '已上线广告',
      starts_at: 1_700_000_000,
      expires_at: 1_700_300_000,
    }),
  ]
  calls = []
  statusError = null
  ordersError = null
  saveError = null
  actionError = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('AdSlotsPage', () => {
  it('renders overview stats, six slot occupancies and order rows, and refetches on window change', async () => {
    renderPage()
    await screen.findByRole('heading', { name: page.sections.overview })

    await waitFor(() => {
      expect(statText(page.stats.newOrders)).toContain('14')
    })
    expect(statText(page.stats.income)).toContain(formatYuan(5_000_000))
    expect(statText(page.stats.impressions)).toContain('1,234')
    expect(statText(page.stats.clicks)).toContain('56')
    expect(callsTo('GET', '/api/admin/ad-slots/status')[0]?.url).toContain('days=14')

    const image1 = screen
      .getByRole('heading', { name: adSlotTitle('image_1') })
      .closest('article')
    expect(image1?.textContent).toContain(page.slots.pendingOrder(12))
    expect(image1?.textContent).toContain(page.slots.owner('alice', 7))
    expect(image1?.textContent).toContain('3 天 · ¥6.00')

    const text1 = screen
      .getByRole('heading', { name: adSlotTitle('text_1') })
      .closest('article')
    expect(text1?.textContent).toContain(page.slots.activeOrder(13))
    expect(text1?.textContent).toContain(page.slots.owner('bob', 8))
    expect(text1?.textContent).toContain(
      page.slots.orderMeta(2, formatYuan(2_000_000), formatDateTime(1_700_300_000)),
    )

    const pendingRow = await waitFor(() => rowFor(12))
    expect(within(pendingRow).getByText('alice')).toBeTruthy()
    expect(within(pendingRow).getByText('#7')).toBeTruthy()
    expect(within(pendingRow).getByText(adSlotTitle('image_1'))).toBeTruthy()
    expect(within(pendingRow).getByText(formatYuan(6_000_000))).toBeTruthy()
    expect(within(pendingRow).getByText(page.orders.status.pending_review)).toBeTruthy()
    expect(
      within(pendingRow).getByRole('button', { name: page.orders.review }),
    ).toBeTruthy()
    const activeRow = rowFor(13)
    expect(within(activeRow).getByText(page.orders.status.active)).toBeTruthy()
    expect(within(activeRow).getByRole('button', { name: page.orders.view })).toBeTruthy()

    fireEvent.click(screen.getByRole('radio', { name: page.window.options.d7 }))
    await waitFor(() => {
      const requests = callsTo('GET', '/api/admin/ad-slots/status')
      expect(requests.at(-1)?.url).toContain('days=7')
    })
    await waitFor(() => {
      expect(statText(page.stats.newOrders)).toContain('7')
    })
  })

  it('saves sale config converted from yuan into micro units and resets the baseline', async () => {
    renderPage()
    const imageInput = (await screen.findByLabelText(config.imagePrice)) as HTMLInputElement
    const textInput = screen.getByLabelText(config.textPrice) as HTMLInputElement
    const minInput = screen.getByLabelText(config.minDays) as HTMLInputElement
    const maxInput = screen.getByLabelText(config.maxDays) as HTMLInputElement
    expect(imageInput.value).toBe('2')
    expect(textInput.value).toBe('1')
    expect(minInput.value).toBe('1')
    expect(maxInput.value).toBe('10')
    expect(
      screen.getByRole('switch', { name: config.enabled }).getAttribute('aria-checked'),
    ).toBe('true')
    const saveButton = screen.getByRole('button', {
      name: config.save,
    }) as HTMLButtonElement
    expect(saveButton.disabled).toBe(true)

    fireEvent.change(imageInput, { target: { value: '2.5' } })
    fireEvent.change(textInput, { target: { value: '1.5' } })
    fireEvent.change(minInput, { target: { value: '2' } })
    fireEvent.change(maxInput, { target: { value: '7' } })
    await waitFor(() => expect(saveButton.disabled).toBe(false))
    fireEvent.click(saveButton)

    await waitFor(() => {
      expect(callsTo('PUT', '/api/admin/ad-slots/config')).toHaveLength(1)
    })
    expect(callsTo('PUT', '/api/admin/ad-slots/config')[0]?.body).toEqual({
      enabled: true,
      image_price_micro_per_day: 2_500_000,
      text_price_micro_per_day: 1_500_000,
      min_days: 2,
      max_days: 7,
    })
    expect(await screen.findByText(config.saved)).toBeTruthy()
    await waitFor(() => expect(saveButton.disabled).toBe(true))
    await waitFor(() => {
      expect(callsTo('GET', '/api/admin/ad-slots/status').length).toBeGreaterThanOrEqual(2)
    })
    expect((screen.getByLabelText(config.imagePrice) as HTMLInputElement).value).toBe('2.5')
    expect((screen.getByLabelText(config.maxDays) as HTMLInputElement).value).toBe('7')
  })

  it('blocks invalid prices and day ranges client-side without sending a config PUT', async () => {
    renderPage()
    const imageInput = await screen.findByLabelText(config.imagePrice)
    fireEvent.change(imageInput, { target: { value: '' } })
    fireEvent.change(screen.getByLabelText(config.textPrice), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: config.save }))
    expect(await screen.findByText(validation.imagePricePositive)).toBeTruthy()
    expect(screen.getByText(validation.textPricePositive)).toBeTruthy()
    expect(callsTo('PUT', '/api/admin/ad-slots/config')).toHaveLength(0)

    fireEvent.change(screen.getByLabelText(config.imagePrice), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText(config.textPrice), { target: { value: '1' } })
    fireEvent.change(screen.getByLabelText(config.minDays), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText(config.maxDays), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: config.save }))
    expect(await screen.findByText(validation.maxDaysTooSmall)).toBeTruthy()
    expect(callsTo('PUT', '/api/admin/ad-slots/config')).toHaveLength(0)

    fireEvent.change(screen.getByLabelText(config.minDays), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: config.save }))
    expect(await screen.findByText(validation.minDaysInvalid)).toBeTruthy()
    expect(callsTo('PUT', '/api/admin/ad-slots/config')).toHaveLength(0)
  })

  it('maps a server config failure to a Chinese toast and keeps the edited value', async () => {
    saveError = 'Failed to save ad slot sale config'
    renderPage()
    const textInput = (await screen.findByLabelText(config.textPrice)) as HTMLInputElement
    fireEvent.change(textInput, { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: config.save }))

    await waitFor(() => {
      expect(callsTo('PUT', '/api/admin/ad-slots/config')).toHaveLength(1)
    })
    expect(await screen.findByText(errors.saveFailed)).toBeTruthy()
    expect(textInput.value).toBe('1.5')
    expect(
      (screen.getByRole('button', { name: config.save }) as HTMLButtonElement).disabled,
    ).toBe(false)
  })

  it('approves a pending order only after confirmation, then refreshes the review data', async () => {
    const dialog = await openReview(12)
    expect(within(dialog).getByText(drawer.reviewTitle(12))).toBeTruthy()
    const preview = dialog.querySelector('img')
    expect(preview?.getAttribute('src')).toBe('https://cdn.example.com/a.png')
    expect(
      within(dialog).getByRole('link', { name: 'https://example.com/landing' }),
    ).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: drawer.approve }))
    expect(await screen.findByText(drawer.approveConfirm.title(12))).toBeTruthy()
    expect(callsTo('POST', '/api/admin/ad-slots/orders/12/approve')).toHaveLength(0)
    fireEvent.click(
      screen.getByRole('button', { name: drawer.approveConfirm.confirm }),
    )

    await waitFor(() => {
      expect(callsTo('POST', '/api/admin/ad-slots/orders/12/approve')).toHaveLength(1)
    })
    expect(await screen.findByText(drawer.toast.approved)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => {
      expect(callsTo('GET', '/api/admin/ad-slots/status').length).toBeGreaterThanOrEqual(2)
      expect(callsTo('GET', '/api/admin/ad-slots/orders').length).toBeGreaterThanOrEqual(2)
    })
    const row = await waitFor(() => rowFor(12))
    expect(within(row).getByText(page.orders.status.active)).toBeTruthy()
  })

  it('keeps the review drawer open and toasts a mapped error when approval fails', async () => {
    actionError = 'Only pending review ad orders can be approved'
    const dialog = await openReview(12)
    fireEvent.click(within(dialog).getByRole('button', { name: drawer.approve }))
    fireEvent.click(
      await screen.findByRole('button', { name: drawer.approveConfirm.confirm }),
    )

    expect(await screen.findByText(errors.notPendingApprove)).toBeTruthy()
    await waitFor(() =>
      expect(screen.queryByText(drawer.approveConfirm.title(12))).toBeNull(),
    )
    expect(screen.getByText(drawer.reviewTitle(12))).toBeTruthy()
  })

  it('blocks an oversized reject note, then rejects with the note after confirmation', async () => {
    const dialog = await openReview(12)
    const noteInput = within(dialog).getByLabelText(drawer.rejectNote)
    fireEvent.change(noteInput, { target: { value: '字'.repeat(501) } })
    expect(within(dialog).getByText('501 / 500')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: drawer.reject }))
    expect(await within(dialog).findByText(drawer.rejectNoteTooLong)).toBeTruthy()
    expect(screen.queryByText(drawer.rejectConfirm.title(12))).toBeNull()
    expect(callsTo('POST', '/api/admin/ad-slots/orders/12/reject')).toHaveLength(0)

    fireEvent.change(noteInput, { target: { value: '素材不合规' } })
    fireEvent.click(within(dialog).getByRole('button', { name: drawer.reject }))
    expect(await screen.findByText(drawer.rejectConfirm.title(12))).toBeTruthy()
    expect(
      screen.getByText(drawer.rejectConfirm.description(formatYuan(6_000_000))),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: drawer.rejectConfirm.confirm }))

    await waitFor(() => {
      expect(callsTo('POST', '/api/admin/ad-slots/orders/12/reject')).toHaveLength(1)
    })
    expect(callsTo('POST', '/api/admin/ad-slots/orders/12/reject')[0]?.body).toEqual({
      note: '素材不合规',
    })
    expect(await screen.findByText(drawer.toast.rejected)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const row = await waitFor(() => rowFor(12))
    expect(within(row).getByText(page.orders.status.rejected)).toBeTruthy()
    expect(within(row).getByText('素材不合规')).toBeTruthy()
  })

  it('renders unsafe material URLs in the review drawer as plain text only', async () => {
    orders = [
      makeAdminOrder({
        image_url: 'javascript:alert(1)',
        target_url: 'data:text/html,hi',
      }),
    ]
    const dialog = await openReview(12)
    expect(dialog.querySelector('img')).toBeNull()
    expect(within(dialog).queryByRole('link')).toBeNull()
    expect(dialog.textContent).toContain('javascript:alert(1)')
    expect(dialog.textContent).toContain(drawer.materialsLabels.unsafeImage)
    expect(dialog.textContent).toContain('data:text/html,hi')
    expect(dialog.textContent).toContain(drawer.materialsLabels.unsafeTarget)
  })

  it('shows empty order states and switches to the filtered empty state', async () => {
    orders = []
    renderPage()
    expect(await screen.findByText(page.orders.empty.title)).toBeTruthy()
    fireEvent.click(
      screen.getByRole('tab', { name: page.orders.status.pending_review }),
    )
    expect(await screen.findByText(page.orders.emptyFiltered.title)).toBeTruthy()
    await waitFor(() => {
      const last = callsTo('GET', '/api/admin/ad-slots/orders').at(-1)
      expect(last?.url).toContain('status=pending_review')
      expect(last?.url).toContain('page=1')
    })
  })

  it('localizes status load and order load failures and recovers on retry', async () => {
    statusError = 'Failed to load ad slot status'
    renderPage()
    expect(await screen.findByText(errors.loadStatus)).toBeTruthy()
    statusError = null
    fireEvent.click(screen.getByRole('button', { name: readme.retry }))
    await screen.findByRole('heading', { name: page.sections.overview })

    ordersError = 'Failed to load ad orders'
    cleanup()
    renderPage()
    await screen.findByRole('heading', { name: page.sections.overview })
    expect(await screen.findByText(errors.loadOrders)).toBeTruthy()
    ordersError = null
    fireEvent.click(screen.getByRole('button', { name: readme.retry }))
    expect(await screen.findByText('#12')).toBeTruthy()
  })
})
