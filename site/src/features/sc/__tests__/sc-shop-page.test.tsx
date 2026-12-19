import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { ScShopPage } from '../ScShopPage'
import {
  formatSC,
  type SCAccount,
  type SCLedgerEntry,
  type SCOrder,
  type SCShopItem,
} from '../sc'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    className,
  }: {
    to: string
    children: React.ReactNode
    className?: string
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}))

const page = copy.pages.consoleScShop
const purchase = page.purchase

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
    sort_order: 1,
    image_url: '',
    ...overrides,
  }
}

function makeOrder(overrides: Partial<SCOrder> = {}): SCOrder {
  return {
    id: 12,
    user_id: 3,
    item_id: 7,
    item_name_snapshot: '抢先体验券',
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

function makeLedger(overrides: Partial<SCLedgerEntry> = {}): SCLedgerEntry {
  return {
    id: 1,
    delta: 200,
    reason: 'review_reward',
    ref: 'review:9',
    note: 'Review reward (listing #3)',
    created_at: 1_700_000_000,
    ...overrides,
  }
}

let account: SCAccount
let shopItems: SCShopItem[]
let orders: SCOrder[]
let ledger: SCLedgerEntry[]
let requests: RecordedRequest[]
let failAccount: boolean
let failShop: boolean
let accountGate: Promise<void> | null
let serverFailure: 'insufficient_sc' | 'insufficient_stock' | null
let nextOrderId: number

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

  if (method === 'GET' && path === '/api/user/sc') {
    if (accountGate) await accountGate
    if (failAccount) {
      return jsonResponse({ success: false, message: 'Failed to load SC account' }, 500)
    }
    return jsonResponse({ success: true, data: account })
  }

  if (method === 'GET' && path === '/api/user/sc-shop') {
    if (failShop) {
      return jsonResponse({ success: false, message: 'Failed to load SC shop' }, 500)
    }
    return jsonResponse({ success: true, data: { balance: account.balance, items: shopItems } })
  }

  if (method === 'GET' && path === '/api/user/sc-shop/orders') {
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

  if (method === 'GET' && path === '/api/user/sc/ledger') {
    const pageNo = Number(query.page ?? 1)
    const pageSize = Number(query.page_size ?? 20)
    const start = (pageNo - 1) * pageSize
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: ledger.length,
        items: ledger.slice(start, start + pageSize),
      },
    })
  }

  if (method === 'POST' && path === '/api/user/sc-shop/purchase') {
    if (serverFailure === 'insufficient_sc') {
      return jsonResponse(
        {
          success: false,
          code: 'insufficient_sc',
          message: 'Insufficient sharer credits for this purchase.',
        },
        402,
      )
    }
    if (serverFailure === 'insufficient_stock') {
      return jsonResponse(
        {
          success: false,
          code: 'insufficient_stock',
          message: 'Insufficient SC shop stock',
        },
        409,
      )
    }
    const itemId = Number(body?.item_id)
    const quantity = Number(body?.quantity)
    const item = shopItems.find((candidate) => candidate.id === itemId)
    if (!item) {
      return jsonResponse({ success: false, message: 'SC shop item not found' }, 404)
    }
    const total = item.price_sc * quantity
    item.stock = item.stock === -1 ? -1 : item.stock - quantity
    account = {
      ...account,
      balance: account.balance - total,
      ledger_count: account.ledger_count + 1,
    }
    const order = makeOrder({
      id: nextOrderId,
      item_id: item.id,
      item_name_snapshot: item.name,
      quantity,
      unit_price_sc: item.price_sc,
      total_sc: total,
      created_at: 1_700_000_500,
      updated_at: 1_700_000_500,
    })
    nextOrderId += 1
    orders = [order, ...orders]
    ledger = [
      makeLedger({
        id: 9000 + order.id,
        delta: -total,
        reason: 'shop_purchase',
        ref: `order:${order.id}`,
        note: `SC shop order #${order.id}`,
        created_at: 1_700_000_500,
      }),
      ...ledger,
    ]
    return jsonResponse({ success: true, data: { order, balance: account.balance } })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  account = { balance: 500, ledger_count: 0 }
  shopItems = []
  orders = []
  ledger = []
  requests = []
  failAccount = false
  failShop = false
  accountGate = null
  serverFailure = null
  nextOrderId = 100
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
        <ScShopPage />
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

async function openPurchaseDialog(name: string): Promise<HTMLElement> {
  fireEvent.click(
    await screen.findByRole('button', { name: page.shop.buyLabel(name) }),
  )
  return screen.findByRole('dialog')
}

function purchasePosts(): RecordedRequest[] {
  return requests.filter((request) => request.path === '/api/user/sc-shop/purchase')
}

describe('ScShopPage', () => {
  it('renders balance, shop items, orders and the ledger from backend data', async () => {
    account = { balance: 500, ledger_count: 4 }
    shopItems = [
      makeItem({
        id: 7,
        name: '抢先体验券',
        image_url: 'https://cdn.example.com/sc.png',
      }),
      makeItem({
        id: 8,
        name: '不限量月卡',
        description: '',
        price_sc: 250,
        stock: -1,
        image_url: 'javascript:alert(1)',
        sort_order: 2,
      }),
      makeItem({
        id: 9,
        name: '已售罄礼包',
        price_sc: 50,
        stock: 0,
        sort_order: 3,
      }),
    ]
    orders = [makeOrder()]
    ledger = [
      makeLedger({ id: 4, delta: 200, reason: 'review_reward' }),
      makeLedger({
        id: 3,
        delta: -100,
        reason: 'shop_purchase',
        ref: 'order:12',
        note: 'SC shop order #12',
      }),
      makeLedger({
        id: 2,
        delta: 30,
        reason: 'admin_adjust',
        ref: 'admin:abc',
        note: '运营补发',
      }),
      makeLedger({
        id: 1,
        delta: 50,
        reason: 'shop_refund',
        ref: 'order:11',
        note: 'Refund for SC shop order #11',
      }),
    ]
    renderPage()

    await screen.findByRole('heading', { name: page.balance.title })
    const balanceSection = sectionByTitle(page.balance.title)
    expect(await within(balanceSection).findByText('500 SC')).toBeTruthy()
    expect(within(balanceSection).getByText('4')).toBeTruthy()
    expect(balanceSection.textContent).toContain(page.balance.earnHint)
    expect(
      within(balanceSection).getByRole('link', { name: page.balance.earnLink }).getAttribute(
        'href',
      ),
    ).toBe('/console/reviews')

    const shopSection = sectionByTitle(page.sections.shop)
    expect(await within(shopSection).findByText('抢先体验券')).toBeTruthy()
    expect(within(shopSection).getByText('100 SC')).toBeTruthy()
    expect(within(shopSection).getByText('剩余 5 件')).toBeTruthy()
    expect(within(shopSection).getByText('250 SC')).toBeTruthy()
    expect(within(shopSection).getByText(page.shop.stock.unlimited)).toBeTruthy()
    expect(within(shopSection).getByText(page.shop.stock.soldOut)).toBeTruthy()
    expect(
      within(shopSection).getByRole('img', { name: page.shop.imageAlt('抢先体验券') }),
    ).toBeTruthy()
    expect(
      document.querySelector('img[src="javascript:alert(1)"]'),
    ).toBeNull()
    expect(
      (
        within(shopSection).getByRole('button', {
          name: page.shop.buyLabel('已售罄礼包'),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
    expect(
      (
        within(shopSection).getByRole('button', {
          name: page.shop.buyLabel('抢先体验券'),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false)

    const ordersSection = sectionByTitle(page.sections.orders)
    const orderRow = (await within(ordersSection).findByText('#12')).closest('tr')
    expect(orderRow).toBeTruthy()
    expect(within(orderRow!).getByText('200 SC')).toBeTruthy()
    expect(within(orderRow!).getByText(page.status.pending)).toBeTruthy()

    const ledgerSection = sectionByTitle(page.sections.ledger)
    expect(await within(ledgerSection).findByText('+200 SC')).toBeTruthy()
    expect(within(ledgerSection).getByText('-100 SC')).toBeTruthy()
    expect(within(ledgerSection).getByText('+30 SC')).toBeTruthy()
    expect(within(ledgerSection).getByText('+50 SC')).toBeTruthy()
    expect(within(ledgerSection).getByText(page.reasons.review_reward)).toBeTruthy()
    expect(within(ledgerSection).getByText(page.reasons.shop_purchase)).toBeTruthy()
    expect(within(ledgerSection).getByText(page.reasons.admin_adjust)).toBeTruthy()
    expect(within(ledgerSection).getByText(page.reasons.shop_refund)).toBeTruthy()
    expect(
      within(ledgerSection).getByText('+200 SC').className,
    ).toContain('text-ok-ink')
    expect(
      within(ledgerSection).getByText('-100 SC').className,
    ).toContain('text-danger')
  })

  it('validates quantity/stock in the purchase dialog and refreshes balance, stock and orders after buying', async () => {
    account = { balance: 500, ledger_count: 0 }
    shopItems = [makeItem()]
    renderPage()

    const dialog = await openPurchaseDialog('抢先体验券')
    expect(within(dialog).getByText(purchase.title('抢先体验券'))).toBeTruthy()
    const quantityInput = within(dialog).getByLabelText(purchase.quantity)

    fireEvent.change(quantityInput, { target: { value: '6' } })
    expect(within(dialog).getByText(purchase.totalValue(6, formatSC(600)))).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: purchase.submit }))
    expect(
      await within(dialog).findByText(purchase.errors.stockInsufficient(5)),
    ).toBeTruthy()
    expect(purchasePosts()).toHaveLength(0)

    fireEvent.change(quantityInput, { target: { value: '2' } })
    expect(within(dialog).getByText(purchase.totalValue(2, formatSC(200)))).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: purchase.submit }))

    await waitFor(() =>
      expect(purchasePosts()).toMatchObject([
        {
          method: 'POST',
          path: '/api/user/sc-shop/purchase',
          body: { item_id: 7, quantity: 2 },
        },
      ]),
    )
    expect(await screen.findByText(purchase.success)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const balanceSection = sectionByTitle(page.balance.title)
    expect(await within(balanceSection).findByText('300 SC')).toBeTruthy()
    const shopSection = sectionByTitle(page.sections.shop)
    expect(await within(shopSection).findByText('剩余 3 件')).toBeTruthy()
    const ordersSection = sectionByTitle(page.sections.orders)
    expect(await within(ordersSection).findByText('#100')).toBeTruthy()
    const ledgerSection = sectionByTitle(page.sections.ledger)
    expect(await within(ledgerSection).findByText('-200 SC')).toBeTruthy()
  })

  it('blocks a purchase whose total exceeds the current SC balance and points to the review rewards', async () => {
    account = { balance: 50, ledger_count: 0 }
    shopItems = [makeItem()]
    renderPage()

    const dialog = await openPurchaseDialog('抢先体验券')
    expect(
      within(dialog).getByText(purchase.totalValue(1, formatSC(100))),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: purchase.submit }))

    expect(
      await within(dialog).findByText(
        purchase.errors.balanceInsufficient(formatSC(50), formatSC(100)),
      ),
    ).toBeTruthy()
    expect(within(dialog).getByText(purchase.earnHint, { exact: false })).toBeTruthy()
    expect(
      within(dialog).getByRole('link', { name: purchase.earnLink }).getAttribute('href'),
    ).toBe('/console/reviews')
    expect(purchasePosts()).toHaveLength(0)
  })

  it('maps server insufficient_sc and insufficient_stock errors inside the dialog', async () => {
    account = { balance: 500, ledger_count: 0 }
    shopItems = [makeItem()]
    renderPage()

    serverFailure = 'insufficient_sc'
    let dialog = await openPurchaseDialog('抢先体验券')
    fireEvent.click(within(dialog).getByRole('button', { name: purchase.submit }))
    expect(await within(dialog).findByText(page.errors.insufficientSc)).toBeTruthy()
    expect(within(dialog).getByText(purchase.earnHint, { exact: false })).toBeTruthy()
    expect(
      within(dialog).getByRole('link', { name: purchase.earnLink }).getAttribute('href'),
    ).toBe('/console/reviews')
    expect(screen.queryByText(purchase.success)).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: purchase.cancel }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    serverFailure = 'insufficient_stock'
    dialog = await openPurchaseDialog('抢先体验券')
    fireEvent.click(within(dialog).getByRole('button', { name: purchase.submit }))
    expect(await within(dialog).findByText(page.errors.insufficientStock)).toBeTruthy()
    expect(screen.queryByText(purchase.success)).toBeNull()
  })

  it('filters orders by status and pages both orders and the ledger', async () => {
    account = { balance: 0, ledger_count: 25 }
    orders = Array.from({ length: 12 }, (_, index) =>
      makeOrder({
        id: index + 1,
        item_name_snapshot:
          index < 10 ? `待处理商品 ${index + 1}` : `已完成商品 ${index - 9}`,
        status: index < 10 ? 'pending' : 'fulfilled',
        fulfilled_at: index < 10 ? 0 : 1_700_000_900,
        updated_at: 1_700_000_100 + index,
      }),
    )
    ledger = Array.from({ length: 25 }, (_, index) =>
      makeLedger({
        id: 100 - index,
        delta: 10,
        reason: 'review_reward',
        ref: `ref-${index + 1}`,
        note: `ledger-note-${index + 1}`,
        created_at: 1_700_000_000 - index,
      }),
    )
    renderPage()

    await screen.findByRole('heading', { name: page.sections.orders })
    const ordersSection = sectionByTitle(page.sections.orders)
    expect(await within(ordersSection).findByText('待处理商品 1')).toBeTruthy()
    expect(within(ordersSection).getByText(page.orders.count(12))).toBeTruthy()
    expect(within(ordersSection).queryByText('已完成商品 1')).toBeNull()

    fireEvent.click(within(ordersSection).getByRole('button', { name: '下一页' }))
    expect(await within(ordersSection).findByText('已完成商品 1')).toBeTruthy()
    expect(
      requests.some(
        (request) =>
          request.path === '/api/user/sc-shop/orders' &&
          request.query.status === undefined &&
          request.query.page === '2',
      ),
    ).toBe(true)

    fireEvent.click(
      within(ordersSection).getByRole('radio', { name: page.status.fulfilled }),
    )
    expect(await within(ordersSection).findByText('已完成商品 2')).toBeTruthy()
    await waitFor(() => expect(within(ordersSection).queryByText('待处理商品 1')).toBeNull())
    expect(within(ordersSection).getByText(page.orders.count(2))).toBeTruthy()
    expect(
      requests.some(
        (request) =>
          request.path === '/api/user/sc-shop/orders' &&
          request.query.status === 'fulfilled' &&
          request.query.page === '1',
      ),
    ).toBe(true)

    const ledgerSection = sectionByTitle(page.sections.ledger)
    expect(await within(ledgerSection).findByText('ledger-note-1')).toBeTruthy()
    expect(within(ledgerSection).getByText(page.ledger.count(25))).toBeTruthy()
    expect(within(ledgerSection).queryByText('ledger-note-21')).toBeNull()

    fireEvent.click(within(ledgerSection).getByRole('button', { name: '下一页' }))
    expect(await within(ledgerSection).findByText('ledger-note-21')).toBeTruthy()
    expect(within(ledgerSection).queryByText('ledger-note-1')).toBeNull()
    expect(
      requests.some(
        (request) =>
          request.path === '/api/user/sc/ledger' &&
          request.query.page === '2' &&
          request.query.page_size === '20',
      ),
    ).toBe(true)
  })

  it('shows empty states for shop, orders and ledger', async () => {
    renderPage()

    expect(await screen.findByText(page.shop.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.shop.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.orders.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.orders.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.ledger.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.ledger.emptyReason)).toBeTruthy()
  })

  it('shows a loading skeleton while the account is pending', async () => {
    account = { balance: 500, ledger_count: 0 }
    let resolveGate: (() => void) | undefined
    accountGate = new Promise<void>((resolve) => {
      resolveGate = resolve
    })
    renderPage()

    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy()
    resolveGate?.()
    accountGate = null

    await screen.findByRole('heading', { name: page.balance.title })
    const balanceSection = sectionByTitle(page.balance.title)
    expect(await within(balanceSection).findByText('500 SC')).toBeTruthy()
  })

  it('localizes an account load failure and recovers on retry', async () => {
    account = { balance: 500, ledger_count: 0 }
    failAccount = true
    renderPage()

    expect(await screen.findByText(page.errors.loadAccount)).toBeTruthy()
    failAccount = false
    fireEvent.click(
      screen.getByRole('button', { name: copy.pages.consoleShared.retry }),
    )

    await screen.findByRole('heading', { name: page.balance.title })
    const balanceSection = sectionByTitle(page.balance.title)
    expect(await within(balanceSection).findByText('500 SC')).toBeTruthy()
  })

  it('localizes a shop load failure and recovers on section retry', async () => {
    account = { balance: 500, ledger_count: 0 }
    shopItems = [makeItem()]
    failShop = true
    renderPage()

    expect(await screen.findByText(page.errors.loadShop)).toBeTruthy()
    failShop = false
    const shopSection = sectionByTitle(page.sections.shop)
    fireEvent.click(
      within(shopSection).getByRole('button', {
        name: copy.pages.consoleShared.retry,
      }),
    )

    expect(await within(shopSection).findByText('抢先体验券')).toBeTruthy()
  })
})
