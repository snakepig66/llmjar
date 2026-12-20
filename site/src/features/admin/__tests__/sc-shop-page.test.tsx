import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'
import {
  SC_MAX_BALANCE,
  formatSC,
  formatSCDelta,
  type ReviewRewardConfig,
  type SCOrderAdminView,
  type SCShopItem,
} from '@/features/sc/sc'

import { ScShopOpsPage } from '../ScShopOpsPage'

const page = copy.pages.adminScShop
const itemsCopy = page.items
const formCopy = page.itemForm
const itemValidation = formCopy.validation
const ordersCopy = page.orders
const actionCopy = page.orderAction
const configCopy = page.reviewConfig
const configValidation = configCopy.validation
const adjustCopy = page.adjust
const adjustValidation = adjustCopy.validation
const scErrors = page.errors

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedRequest {
  method: string
  path: string
  query: Record<string, string>
  body: Record<string, unknown> | null
}

function makeItem(overrides: Partial<SCShopItem> = {}): SCShopItem {
  return {
    id: 7,
    name: '抢先体验券',
    description: '兑换体验',
    price_sc: 100,
    stock: 5,
    enabled: true,
    sort_order: 2,
    image_url: 'https://cdn.example.com/sc.png',
    medal_code: '',
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
    ...overrides,
  }
}

function makeOrder(overrides: Partial<SCOrderAdminView> = {}): SCOrderAdminView {
  return {
    id: 1,
    user_id: 70,
    username: 'alice',
    item_id: 70,
    item_name_snapshot: '订单商品A',
    quantity: 2,
    unit_price_sc: 100,
    total_sc: 200,
    status: 'pending',
    note: '',
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
    fulfilled_by: 0,
    fulfilled_at: 0,
    ...overrides,
  }
}

let items: SCShopItem[]
let orders: SCOrderAdminView[]
let config: ReviewRewardConfig
let balances: Map<number, number>
let requests: RecordedRequest[]
let failItems: boolean
let itemsGate: Promise<void> | null
let deleteFailure: string | null
let configFailure: string | null
let nextItemId: number

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const parsed = new URL(String(input), 'http://localhost')
  const path = parsed.pathname
  const method = init?.method ?? 'GET'
  let body: Record<string, unknown> | null = null
  if (typeof init?.body === 'string') {
    try {
      body = JSON.parse(init.body) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  const query = Object.fromEntries(parsed.searchParams.entries())
  requests.push({ method, path, query, body })

  if (method === 'GET' && path === '/api/admin/sc-shop/items') {
    if (itemsGate) await itemsGate
    if (failItems) {
      return jsonResponse({ success: false, message: 'Failed to load SC shop items' }, 500)
    }
    return jsonResponse({ success: true, data: { items } })
  }

  if (method === 'POST' && path === '/api/admin/sc-shop/items') {
    const now = 1_700_001_000
    const created = makeItem({
      id: nextItemId,
      name: String(body?.name ?? ''),
      description: String(body?.description ?? ''),
      price_sc: Number(body?.price_sc ?? 0),
      stock: Number(body?.stock ?? 0),
      enabled: Boolean(body?.enabled),
      sort_order: Number(body?.sort_order ?? 0),
      image_url: String(body?.image_url ?? ''),
      created_at: now,
      updated_at: now,
    })
    nextItemId += 1
    items = [...items, created]
    return jsonResponse({ success: true, data: created })
  }

  const itemMatch = /^\/api\/admin\/sc-shop\/items\/(\d+)$/.exec(path)
  if (itemMatch) {
    const id = Number(itemMatch[1])
    if (method === 'PUT') {
      const existing = items.find((item) => item.id === id)
      if (!existing) {
        return jsonResponse({ success: false, message: 'SC shop item not found' }, 404)
      }
      const updated: SCShopItem = {
        ...existing,
        name: String(body?.name ?? existing.name),
        description: String(body?.description ?? existing.description),
        price_sc: Number(body?.price_sc ?? existing.price_sc),
        stock: Number(body?.stock ?? existing.stock),
        enabled: Boolean(body?.enabled),
        sort_order: Number(body?.sort_order ?? existing.sort_order),
        image_url: String(body?.image_url ?? existing.image_url),
        updated_at: 1_700_001_100,
      }
      items = items.map((item) => (item.id === id ? updated : item))
      return jsonResponse({ success: true, data: updated })
    }
    if (method === 'DELETE') {
      if (deleteFailure) {
        return jsonResponse({ success: false, message: deleteFailure }, 409)
      }
      items = items.filter((item) => item.id !== id)
      return jsonResponse({ success: true, data: { id, deleted: true } })
    }
  }

  if (method === 'GET' && path === '/api/admin/sc-shop/orders') {
    const status = query.status ?? ''
    const filtered = status ? orders.filter((order) => order.status === status) : orders
    const pageNo = Number(query.page ?? 1)
    const pageSize = Number(query.page_size ?? 10)
    const start = (pageNo - 1) * pageSize
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: filtered.length,
        items: filtered.slice(start, start + pageSize),
      },
    })
  }

  const orderActionMatch =
    /^\/api\/admin\/sc-shop\/orders\/(\d+)\/(fulfill|cancel)$/.exec(path)
  if (method === 'POST' && orderActionMatch) {
    const id = Number(orderActionMatch[1])
    const action = orderActionMatch[2]
    const existing = orders.find((order) => order.id === id)
    if (!existing) {
      return jsonResponse({ success: false, message: 'SC shop order not found' }, 404)
    }
    if (existing.status !== 'pending') {
      return jsonResponse(
        {
          success: false,
          message:
            action === 'fulfill'
              ? 'Only pending SC orders can be fulfilled'
              : 'Only pending SC orders can be cancelled',
        },
        409,
      )
    }
    const note = String(body?.note ?? '')
    const now = 1_700_002_000
    const updated: SCOrderAdminView =
      action === 'fulfill'
        ? {
            ...existing,
            status: 'fulfilled',
            note,
            fulfilled_by: 1,
            fulfilled_at: now,
            updated_at: now,
          }
        : {
            ...existing,
            status: 'cancelled',
            note: note || existing.note,
            updated_at: now,
          }
    orders = orders.map((order) => (order.id === id ? updated : order))
    return jsonResponse({ success: true, data: updated })
  }

  if (method === 'GET' && path === '/api/growth/review-config') {
    return jsonResponse({ success: true, data: config })
  }

  if (method === 'PUT' && path === '/api/growth/review-config') {
    if (configFailure) {
      return jsonResponse({ success: false, message: configFailure }, 400)
    }
    config = {
      daily_reviews_per_channel: Number(body?.daily_reviews_per_channel ?? 0),
      sc_review_reward: Number(body?.sc_review_reward ?? 0),
    }
    return jsonResponse({ success: true, data: config })
  }

  if (method === 'POST' && path === '/api/admin/sc/adjust') {
    const userId = Number(body?.user_id)
    const delta = Number(body?.delta)
    if (!balances.has(userId)) {
      return jsonResponse({ success: false, message: 'User not found' }, 404)
    }
    const balance = (balances.get(userId) ?? 0) + delta
    if (balance < 0) {
      return jsonResponse({ success: false, message: 'Insufficient SC balance' }, 409)
    }
    if (balance > SC_MAX_BALANCE) {
      return jsonResponse({ success: false, message: 'SC balance limit exceeded' }, 409)
    }
    balances.set(userId, balance)
    return jsonResponse({
      success: true,
      data: { user_id: userId, delta, balance, ref: 'admin:test' },
    })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  items = []
  orders = []
  config = { daily_reviews_per_channel: 0, sc_review_reward: 0 }
  balances = new Map([
    [7, 100],
    [8, 5],
    [9, SC_MAX_BALANCE],
  ])
  requests = []
  failItems = false
  itemsGate = null
  deleteFailure = null
  configFailure = null
  nextItemId = 100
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
        <ScShopOpsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function sectionByTitle(title: string): HTMLElement {
  const heading = screen.getByRole('heading', { name: title })
  const section = heading.closest('section')
  if (!section) throw new Error(`section not found: ${title}`)
  return section
}

function postsTo(suffix: string): RecordedRequest[] {
  return requests.filter(
    (request) => request.method === 'POST' && request.path.endsWith(suffix),
  )
}

describe('ScShopOpsPage', () => {
  it('renders items, orders, review config and adjustment sections from backend data', async () => {
    items = [
      makeItem(),
      makeItem({
        id: 8,
        name: '不限量月卡',
        description: '',
        price_sc: 1_000_000_000_000,
        stock: -1,
        enabled: false,
        sort_order: 0,
        image_url: 'javascript:alert(1)',
      }),
    ]
    orders = [
      makeOrder(),
      makeOrder({
        id: 2,
        user_id: 71,
        username: 'bob',
        item_id: 71,
        item_name_snapshot: '订单商品B',
        quantity: 1,
        unit_price_sc: 10,
        total_sc: 10,
        status: 'fulfilled',
        note: '已发货',
        fulfilled_by: 1,
        fulfilled_at: 1_700_000_500,
        updated_at: 1_700_000_500,
      }),
    ]
    config = { daily_reviews_per_channel: 2, sc_review_reward: 10 }
    renderPage()

    const itemsSection = sectionByTitle(page.sections.items)
    const firstItemRow = (await within(itemsSection).findByText('抢先体验券')).closest('tr')
    expect(firstItemRow).toBeTruthy()
    expect(within(firstItemRow!).getByText('100 SC')).toBeTruthy()
    expect(within(firstItemRow!).getByText('5')).toBeTruthy()
    expect(within(firstItemRow!).getByText(itemsCopy.enabledTag)).toBeTruthy()
    expect(within(firstItemRow!).getByText('2')).toBeTruthy()
    expect(within(firstItemRow!).getByRole('img', { name: '抢先体验券' })).toBeTruthy()

    const secondItemRow = (await within(itemsSection).findByText('不限量月卡')).closest('tr')
    expect(secondItemRow).toBeTruthy()
    expect(within(secondItemRow!).getByText(itemsCopy.unlimitedStock)).toBeTruthy()
    expect(within(secondItemRow!).getByText(itemsCopy.disabledTag)).toBeTruthy()
    expect(within(secondItemRow!).getByText(itemsCopy.descriptionEmpty)).toBeTruthy()
    expect(within(secondItemRow!).getByText(itemsCopy.imageNone)).toBeTruthy()
    expect(document.querySelector('img[src="javascript:alert(1)"]')).toBeNull()

    const ordersSection = sectionByTitle(page.sections.orders)
    const pendingRow = (await within(ordersSection).findByText('alice')).closest('tr')
    expect(pendingRow).toBeTruthy()
    expect(within(pendingRow!).getByText('订单商品A')).toBeTruthy()
    expect(within(pendingRow!).getByText('待处理')).toBeTruthy()
    expect(
      within(pendingRow!).getByRole('button', { name: actionCopy.fulfill.title(1) }),
    ).toBeTruthy()
    expect(
      within(pendingRow!).getByRole('button', { name: actionCopy.cancel.title(1) }),
    ).toBeTruthy()

    const fulfilledRow = (await within(ordersSection).findByText('bob')).closest('tr')
    expect(fulfilledRow).toBeTruthy()
    expect(within(fulfilledRow!).getByText('已完成')).toBeTruthy()
    expect(within(fulfilledRow!).getByText('已发货')).toBeTruthy()
    expect(within(fulfilledRow!).queryByRole('button', { name: /订单 #2/ })).toBeNull()

    const configSection = sectionByTitle(page.sections.reviewConfig)
    const dailyInput = (await within(configSection).findByLabelText(
      configCopy.daily,
    )) as HTMLInputElement
    const rewardInput = within(configSection).getByLabelText(
      configCopy.reward,
    ) as HTMLInputElement
    expect(dailyInput.value).toBe('2')
    expect(rewardInput.value).toBe('10')

    const adjustSection = sectionByTitle(page.sections.adjust)
    expect(within(adjustSection).getByLabelText(adjustCopy.userId)).toBeTruthy()
    expect(within(adjustSection).getByLabelText(adjustCopy.delta)).toBeTruthy()
    expect(within(adjustSection).getByLabelText(adjustCopy.reason)).toBeTruthy()
  })

  it('validates and creates an item with trimmed fields, enabled state and an exact payload', async () => {
    items = []
    renderPage()
    const itemsSection = sectionByTitle(page.sections.items)
    await within(itemsSection).findByText(itemsCopy.emptyTitle)

    fireEvent.click(
      within(itemsSection).getByRole('button', { name: itemsCopy.create }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(formCopy.createTitle)).toBeTruthy()
    const saveButton = () =>
      within(dialog).getByRole('button', { name: formCopy.save }) as HTMLButtonElement
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(within(dialog).getByLabelText(formCopy.name), {
      target: { value: '   ' },
    })
    fireEvent.change(within(dialog).getByLabelText(formCopy.price), {
      target: { value: '100' },
    })
    fireEvent.click(saveButton())
    expect(await within(dialog).findByText(itemValidation.nameRequired)).toBeTruthy()
    expect(postsTo('/api/admin/sc-shop/items')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText(formCopy.name), {
      target: { value: '  抢先体验券  ' },
    })
    fireEvent.change(within(dialog).getByLabelText(formCopy.price), {
      target: { value: 'abc' },
    })
    fireEvent.click(saveButton())
    expect(await within(dialog).findByText(itemValidation.priceInvalid)).toBeTruthy()
    expect(postsTo('/api/admin/sc-shop/items')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText(formCopy.price), {
      target: { value: '100' },
    })
    fireEvent.change(within(dialog).getByLabelText(formCopy.imageUrl), {
      target: { value: 'javascript:alert(1)' },
    })
    fireEvent.click(saveButton())
    expect(await within(dialog).findByText(itemValidation.imageUrlInvalid)).toBeTruthy()
    expect(postsTo('/api/admin/sc-shop/items')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText(formCopy.imageUrl), {
      target: { value: ' /sc/a.png ' },
    })
    fireEvent.change(within(dialog).getByLabelText(formCopy.stock), {
      target: { value: '-2' },
    })
    fireEvent.click(saveButton())
    expect(await within(dialog).findByText(itemValidation.stockInvalid)).toBeTruthy()
    expect(postsTo('/api/admin/sc-shop/items')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText(formCopy.stock), {
      target: { value: '-1' },
    })
    fireEvent.change(within(dialog).getByLabelText(formCopy.sortOrder), {
      target: { value: '1000001' },
    })
    fireEvent.click(saveButton())
    expect(await within(dialog).findByText(itemValidation.sortOrderInvalid)).toBeTruthy()
    expect(postsTo('/api/admin/sc-shop/items')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText(formCopy.sortOrder), {
      target: { value: '2' },
    })
    fireEvent.change(within(dialog).getByLabelText(formCopy.description), {
      target: { value: ' 说明 ' },
    })
    const enabledSwitch = within(dialog).getByRole('switch', { name: formCopy.enabled })
    expect(enabledSwitch.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(enabledSwitch)
    expect(enabledSwitch.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(postsTo('/api/admin/sc-shop/items')).toMatchObject([
        {
          body: {
            name: '抢先体验券',
            description: '说明',
            price_sc: 100,
            stock: -1,
            enabled: true,
            sort_order: 2,
            image_url: '/sc/a.png',
          },
        },
      ]),
    )
    expect(await screen.findByText(itemsCopy.toast.created)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const createdRow = (await within(itemsSection).findByText('抢先体验券')).closest('tr')
    expect(createdRow).toBeTruthy()
    expect(within(createdRow!).getByText(itemsCopy.enabledTag)).toBeTruthy()
    expect(within(createdRow!).getByText(itemsCopy.unlimitedStock)).toBeTruthy()
  })

  it('edits an item and sends the full field set with PUT', async () => {
    items = [makeItem()]
    renderPage()
    const itemsSection = sectionByTitle(page.sections.items)
    await within(itemsSection).findByText('抢先体验券')

    fireEvent.click(
      within(itemsSection).getByRole('button', {
        name: itemsCopy.editLabel('抢先体验券'),
      }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(formCopy.editTitle('抢先体验券')),
    ).toBeTruthy()
    expect(
      (within(dialog).getByLabelText(formCopy.name) as HTMLInputElement).value,
    ).toBe('抢先体验券')
    expect(
      (within(dialog).getByLabelText(formCopy.price) as HTMLInputElement).value,
    ).toBe('100')
    expect(
      (within(dialog).getByLabelText(formCopy.stock) as HTMLInputElement).value,
    ).toBe('5')
    expect(
      (within(dialog).getByLabelText(formCopy.imageUrl) as HTMLInputElement).value,
    ).toBe('https://cdn.example.com/sc.png')
    expect(
      within(dialog).getByRole('switch', { name: formCopy.enabled }).getAttribute(
        'aria-checked',
      ),
    ).toBe('true')

    fireEvent.change(within(dialog).getByLabelText(formCopy.name), {
      target: { value: ' 改名礼包 ' },
    })
    fireEvent.change(within(dialog).getByLabelText(formCopy.stock), {
      target: { value: '-1' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: formCopy.save }))

    await waitFor(() => {
      const put = requests.find(
        (request) =>
          request.method === 'PUT' && request.path === '/api/admin/sc-shop/items/7',
      )
      expect(put?.body).toEqual({
        name: '改名礼包',
        description: '兑换体验',
        price_sc: 100,
        stock: -1,
        enabled: true,
        sort_order: 2,
        image_url: 'https://cdn.example.com/sc.png',
        medal_code: '',
      })
    })
    expect(await screen.findByText(itemsCopy.toast.updated)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const updatedRow = (await within(itemsSection).findByText('改名礼包')).closest('tr')
    expect(updatedRow).toBeTruthy()
    expect(within(updatedRow!).getByText(itemsCopy.unlimitedStock)).toBeTruthy()
  })

  it('confirms deletion and translates the pending-order 409 before deleting cleanly', async () => {
    items = [makeItem()]
    deleteFailure = 'SC shop item has pending orders and cannot be deleted'
    renderPage()
    const itemsSection = sectionByTitle(page.sections.items)
    await within(itemsSection).findByText('抢先体验券')

    fireEvent.click(
      within(itemsSection).getByRole('button', {
        name: itemsCopy.deleteLabel('抢先体验券'),
      }),
    )
    let dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText(itemsCopy.deleteDialog.title('抢先体验券')),
    ).toBeTruthy()
    expect(
      within(dialog).getByText(itemsCopy.deleteDialog.description),
    ).toBeTruthy()
    fireEvent.click(
      within(dialog).getByRole('button', { name: itemsCopy.deleteDialog.confirm }),
    )
    expect(await screen.findByText(scErrors.itemHasPendingOrders)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(itemsSection).getByText('抢先体验券')).toBeTruthy()

    deleteFailure = null
    fireEvent.click(
      within(itemsSection).getByRole('button', {
        name: itemsCopy.deleteLabel('抢先体验券'),
      }),
    )
    dialog = await screen.findByRole('dialog')
    fireEvent.click(
      within(dialog).getByRole('button', { name: itemsCopy.deleteDialog.confirm }),
    )
    expect(await screen.findByText(itemsCopy.toast.deleted)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await within(itemsSection).findByText(itemsCopy.emptyTitle)).toBeTruthy()
    expect(
      requests.filter(
        (request) =>
          request.method === 'DELETE' && request.path === '/api/admin/sc-shop/items/7',
      ),
    ).toHaveLength(2)
  })

  it('filters orders and fulfills a pending order with a trimmed note', async () => {
    orders = [
      makeOrder(),
      makeOrder({
        id: 2,
        user_id: 71,
        username: 'bob',
        item_id: 71,
        item_name_snapshot: '订单商品B',
        status: 'fulfilled',
        fulfilled_at: 1_700_000_500,
        updated_at: 1_700_000_500,
      }),
    ]
    renderPage()
    const ordersSection = sectionByTitle(page.sections.orders)
    expect(await within(ordersSection).findByText('alice')).toBeTruthy()

    fireEvent.click(
      within(ordersSection).getByRole('tab', { name: ordersCopy.filters.fulfilled }),
    )
    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.path === '/api/admin/sc-shop/orders' &&
            request.query.status === 'fulfilled',
        ),
      ).toBe(true),
    )
    await waitFor(() => expect(within(ordersSection).queryByText('#1')).toBeNull())

    fireEvent.click(
      within(ordersSection).getByRole('tab', { name: ordersCopy.filters.all }),
    )
    expect(await within(ordersSection).findByText('#1')).toBeTruthy()

    fireEvent.click(
      within(ordersSection).getByRole('button', {
        name: actionCopy.fulfill.title(1),
      }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(actionCopy.fulfill.title(1))).toBeTruthy()
    expect(within(dialog).getByText(actionCopy.fulfill.description)).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(actionCopy.note), {
      target: { value: '  已发货  ' },
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: actionCopy.fulfill.confirm }),
    )

    await waitFor(() =>
      expect(postsTo('/api/admin/sc-shop/orders/1/fulfill')).toMatchObject([
        { body: { note: '已发货' } },
      ]),
    )
    expect(await screen.findByText(actionCopy.fulfill.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => {
      const row = within(ordersSection).getByText('#1').closest('tr')
      expect(row).toBeTruthy()
      expect(within(row!).getByText('已完成')).toBeTruthy()
      expect(within(row!).getByText('已发货')).toBeTruthy()
    })
  })

  it('validates the note, confirms the refund hint and cancels a pending order', async () => {
    orders = [
      makeOrder({
        id: 5,
        item_name_snapshot: '限量礼包',
        quantity: 2,
        unit_price_sc: 100,
        total_sc: 200,
      }),
    ]
    renderPage()
    const ordersSection = sectionByTitle(page.sections.orders)
    await within(ordersSection).findByText('alice')

    fireEvent.click(
      within(ordersSection).getByRole('button', {
        name: actionCopy.cancel.title(5),
      }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(actionCopy.cancel.title(5))).toBeTruthy()
    expect(
      within(dialog).getByText(actionCopy.cancel.description(formatSC(200))),
    ).toBeTruthy()

    const noteInput = within(dialog).getByLabelText(actionCopy.note)
    fireEvent.change(noteInput, { target: { value: '字'.repeat(501) } })
    fireEvent.click(
      within(dialog).getByRole('button', { name: actionCopy.cancel.confirm }),
    )
    expect(await within(dialog).findByText(actionCopy.noteTooLong)).toBeTruthy()
    expect(postsTo('/api/admin/sc-shop/orders/5/cancel')).toHaveLength(0)

    fireEvent.change(noteInput, { target: { value: ' 不想要了 ' } })
    fireEvent.click(
      within(dialog).getByRole('button', { name: actionCopy.cancel.confirm }),
    )
    await waitFor(() =>
      expect(postsTo('/api/admin/sc-shop/orders/5/cancel')).toMatchObject([
        { body: { note: '不想要了' } },
      ]),
    )
    expect(await screen.findByText(actionCopy.cancel.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => {
      const row = within(ordersSection).getByText('#5').closest('tr')
      expect(row).toBeTruthy()
      expect(within(row!).getByText('已取消')).toBeTruthy()
      expect(within(row!).getByText('不想要了')).toBeTruthy()
    })
  })

  it('pages SC orders with the total count', async () => {
    orders = Array.from({ length: 12 }, (_, index) =>
      makeOrder({
        id: index + 1,
        user_id: 70 + index,
        username: `user-${index + 1}`,
        item_id: 70 + index,
        item_name_snapshot: `订单商品 ${index + 1}`,
        status: index < 10 ? 'pending' : 'fulfilled',
        fulfilled_at: index < 10 ? 0 : 1_700_000_900,
        updated_at: 1_700_000_100 + index,
      }),
    )
    renderPage()
    const ordersSection = sectionByTitle(page.sections.orders)
    expect(await within(ordersSection).findByText('订单商品 1')).toBeTruthy()
    expect(within(ordersSection).getByText(ordersCopy.count(12))).toBeTruthy()
    expect(within(ordersSection).queryByText('订单商品 11')).toBeNull()

    fireEvent.click(within(ordersSection).getByRole('button', { name: '下一页' }))
    expect(await within(ordersSection).findByText('订单商品 11')).toBeTruthy()
    expect(within(ordersSection).queryByText('订单商品 1')).toBeNull()
    expect(
      requests.some(
        (request) =>
          request.path === '/api/admin/sc-shop/orders' && request.query.page === '2',
      ),
    ).toBe(true)
  })

  it('validates and saves the review reward configuration, then keeps edits on a server failure', async () => {
    config = { daily_reviews_per_channel: 2, sc_review_reward: 10 }
    renderPage()
    const configSection = sectionByTitle(page.sections.reviewConfig)
    const dailyInput = (await within(configSection).findByLabelText(
      configCopy.daily,
    )) as HTMLInputElement
    const rewardInput = within(configSection).getByLabelText(
      configCopy.reward,
    ) as HTMLInputElement
    const saveButton = () =>
      within(configSection).getByRole('button', {
        name: configCopy.save,
      }) as HTMLButtonElement
    const putCalls = () =>
      requests.filter(
        (request) =>
          request.method === 'PUT' && request.path === '/api/growth/review-config',
      )

    expect(dailyInput.value).toBe('2')
    expect(rewardInput.value).toBe('10')
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(dailyInput, { target: { value: '-1' } })
    fireEvent.click(saveButton())
    expect(await within(configSection).findByText(configValidation.dailyInvalid)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)

    fireEvent.change(dailyInput, { target: { value: '3' } })
    fireEvent.change(rewardInput, { target: { value: '1000001' } })
    fireEvent.click(saveButton())
    expect(await within(configSection).findByText(configValidation.rewardInvalid)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)

    fireEvent.change(rewardInput, { target: { value: '50' } })
    fireEvent.click(saveButton())
    await waitFor(() =>
      expect(putCalls()).toMatchObject([
        { body: { daily_reviews_per_channel: 3, sc_review_reward: 50 } },
      ]),
    )
    expect(await screen.findByText(configCopy.saved)).toBeTruthy()
    await waitFor(() => expect(saveButton().disabled).toBe(true))
    expect(dailyInput.value).toBe('3')
    expect(rewardInput.value).toBe('50')

    configFailure = 'Failed to save review reward config'
    fireEvent.change(dailyInput, { target: { value: '4' } })
    fireEvent.click(saveButton())
    expect(await screen.findByText(scErrors.saveReviewConfigFailed)).toBeTruthy()
    expect(putCalls()).toHaveLength(2)
    expect(dailyInput.value).toBe('4')
  })

  it('validates and applies SC adjustments, then surfaces insufficient balance, missing user and limit failures', async () => {
    renderPage()
    const adjustSection = sectionByTitle(page.sections.adjust)
    const userIdInput = within(adjustSection).getByLabelText(
      adjustCopy.userId,
    ) as HTMLInputElement
    const deltaInput = within(adjustSection).getByLabelText(
      adjustCopy.delta,
    ) as HTMLInputElement
    const reasonInput = within(adjustSection).getByLabelText(
      adjustCopy.reason,
    ) as HTMLInputElement
    const submitButton = () =>
      within(adjustSection).getByRole('button', {
        name: adjustCopy.submit,
      }) as HTMLButtonElement
    const adjustPosts = () =>
      requests.filter(
        (request) =>
          request.method === 'POST' && request.path === '/api/admin/sc/adjust',
      )

    fireEvent.click(submitButton())
    expect(await within(adjustSection).findByText(adjustValidation.userIdInvalid)).toBeTruthy()
    expect(adjustPosts()).toHaveLength(0)

    fireEvent.change(userIdInput, { target: { value: '7' } })
    fireEvent.change(deltaInput, { target: { value: '0' } })
    fireEvent.click(submitButton())
    expect(await within(adjustSection).findByText(adjustValidation.deltaZero)).toBeTruthy()
    expect(adjustPosts()).toHaveLength(0)

    fireEvent.change(deltaInput, { target: { value: '10' } })
    fireEvent.change(reasonInput, { target: { value: '长'.repeat(501) } })
    fireEvent.click(submitButton())
    expect(
      await within(adjustSection).findByText(adjustValidation.reasonTooLong),
    ).toBeTruthy()
    expect(adjustPosts()).toHaveLength(0)

    fireEvent.change(deltaInput, { target: { value: '-20' } })
    fireEvent.change(reasonInput, { target: { value: ' 补发 ' } })
    fireEvent.click(submitButton())
    await waitFor(() =>
      expect(adjustPosts()).toMatchObject([
        { body: { user_id: 7, delta: -20, reason: '补发' } },
      ]),
    )
    expect(await screen.findByText(adjustCopy.successToast)).toBeTruthy()
    expect(
      await within(adjustSection).findByText(
        adjustCopy.result(7, formatSCDelta(-20), formatSC(80)),
      ),
    ).toBeTruthy()
    expect(deltaInput.value).toBe('')
    expect(reasonInput.value).toBe('')
    expect(userIdInput.value).toBe('7')

    fireEvent.change(userIdInput, { target: { value: '8' } })
    fireEvent.change(deltaInput, { target: { value: '-10' } })
    fireEvent.change(reasonInput, { target: { value: '扣回' } })
    fireEvent.click(submitButton())
    expect(await screen.findByText(scErrors.insufficientBalance)).toBeTruthy()
    expect(within(adjustSection).queryByText(adjustCopy.resultTitle)).toBeNull()

    fireEvent.change(userIdInput, { target: { value: '999' } })
    fireEvent.change(deltaInput, { target: { value: '10' } })
    fireEvent.click(submitButton())
    expect(await screen.findByText(scErrors.userNotFound)).toBeTruthy()

    fireEvent.change(userIdInput, { target: { value: '9' } })
    fireEvent.change(deltaInput, { target: { value: '10' } })
    fireEvent.click(submitButton())
    expect(await screen.findByText(scErrors.balanceLimit)).toBeTruthy()
  })

  it('shows empty states for items and orders while keeping the config and adjust forms', async () => {
    config = { daily_reviews_per_channel: 0, sc_review_reward: 0 }
    renderPage()

    const itemsSection = sectionByTitle(page.sections.items)
    expect(await within(itemsSection).findByText(itemsCopy.emptyTitle)).toBeTruthy()
    expect(within(itemsSection).getByText(itemsCopy.emptyNext)).toBeTruthy()
    const ordersSection = sectionByTitle(page.sections.orders)
    expect(await within(ordersSection).findByText(ordersCopy.empty.title)).toBeTruthy()
    expect(within(ordersSection).getByText(ordersCopy.empty.next)).toBeTruthy()

    const configSection = sectionByTitle(page.sections.reviewConfig)
    expect(
      (await within(configSection).findByLabelText(configCopy.daily) as HTMLInputElement)
        .value,
    ).toBe('0')
    expect(
      (within(configSection).getByLabelText(configCopy.reward) as HTMLInputElement).value,
    ).toBe('0')
    expect(
      within(sectionByTitle(page.sections.adjust)).getByRole('button', {
        name: adjustCopy.submit,
      }),
    ).toBeTruthy()
  })

  it('shows a loading skeleton, localizes the item load failure and recovers on retry', async () => {
    items = [makeItem()]
    failItems = true
    let resolveGate: (() => void) | undefined
    itemsGate = new Promise<void>((resolve) => {
      resolveGate = resolve
    })
    renderPage()
    const itemsSection = sectionByTitle(page.sections.items)
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy()
    resolveGate?.()
    itemsGate = null

    expect(await within(itemsSection).findByText(scErrors.loadItems)).toBeTruthy()
    failItems = false
    fireEvent.click(
      within(itemsSection).getByRole('button', {
        name: copy.pages.adminCommon.retry,
      }),
    )
    expect(await within(itemsSection).findByText('抢先体验券')).toBeTruthy()
  })
})
