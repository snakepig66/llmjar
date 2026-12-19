import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { SellerListingReviewsPanel } from '../components/SellerListingReviewsPanel'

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

const page = copy.pages.sellerListingEdit.reviews
const removal = page.remove
const shared = copy.pages.reviews

function sellerReview(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    listing_id: 7,
    model: 'deepseek-flash',
    rating: 4,
    content: `渠道评价 ${id}`,
    images: [],
    status: 'visible',
    buyer_code: `7f3a9c${String(id).padStart(2, '0')}`,
    created_at: '2026-10-25T09:00:00+08:00',
    updated_at: '2026-10-25T09:00:00+08:00',
    ...overrides,
  }
}

interface RecordedCall {
  method: string
  url: string
}

interface RemovalConfig {
  sc_remove_bad_cost: number
  bad_rating_threshold: number
}

interface Failure {
  status: number
  body: Record<string, unknown>
}

let rows: Array<ReturnType<typeof sellerReview>> = []
let calls: RecordedCall[] = []
let removalConfig: unknown = { sc_remove_bad_cost: 50, bad_rating_threshold: 3 }
let configFails = false
let listFails = false
let removalFailure: Failure | null = null
let pendingRemoval: Promise<Response> | null = null

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = (init?.method ?? 'GET').toUpperCase()
  const parsed = new URL(url, 'http://localhost')
  calls.push({ method, url })

  if (method === 'GET' && parsed.pathname === '/api/channel-review/removal-config') {
    if (configFails) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({ success: true, data: removalConfig })
  }

  if (method === 'POST' && /^\/api\/channel-review\/reviews\/\d+\/remove-sc$/.test(parsed.pathname)) {
    if (pendingRemoval) return pendingRemoval
    if (removalFailure) return jsonResponse(removalFailure.body, removalFailure.status)
    const id = Number(parsed.pathname.split('/').at(-2))
    rows = rows.map((row) => (row.id === id ? { ...row, status: 'hidden' } : row))
    const updated = rows.find((row) => row.id === id)
    return jsonResponse({
      success: true,
      data: {
        review: updated,
        balance: 10,
        cost: (removalConfig as RemovalConfig).sc_remove_bad_cost,
      },
    })
  }

  if (method === 'GET' && parsed.pathname === '/api/marketplace/seller/listings/7/reviews') {
    if (listFails) return jsonResponse({ success: false, message: 'failed to query reviews' }, 500)
    const pageNo = Number(parsed.searchParams.get('p') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 5)
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: rows.length,
        items: rows.slice((pageNo - 1) * pageSize, pageNo * pageSize),
      },
    })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  rows = [sellerReview(1)]
  calls = []
  removalConfig = { sc_remove_bad_cost: 50, bad_rating_threshold: 3 }
  configFails = false
  listFails = false
  removalFailure = null
  pendingRemoval = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0 },
      mutations: { retry: false },
    },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SellerListingReviewsPanel listingId={7} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function listCalls(): RecordedCall[] {
  return calls.filter(
    (call) =>
      call.method === 'GET' &&
      call.url.startsWith('/api/marketplace/seller/listings/7/reviews'),
  )
}

function removalPostCalls(): RecordedCall[] {
  return calls.filter(
    (call) => call.method === 'POST' && call.url.startsWith('/api/channel-review/reviews/'),
  )
}

function rowOf(text: string): HTMLTableRowElement {
  const row = screen.getByText(text).closest('tr')
  expect(row).not.toBeNull()
  return row as HTMLTableRowElement
}

describe('SellerListingReviewsPanel', () => {
  it('renders buyer code, rating, content, status and time for visible and hidden reviews', async () => {
    rows = [
      sellerReview(1, { content: '响应很快，稳定' }),
      sellerReview(2, {
        rating: 2,
        content: '偶尔超时',
        status: 'hidden',
        buyer_code: '7f3a9c22',
        created_at: '2026-10-24T10:00:00+08:00',
      }),
    ]
    renderPanel()

    expect(await screen.findByText('响应很快，稳定')).toBeTruthy()
    const visibleRow = rowOf('响应很快，稳定')
    expect(within(visibleRow).getByText('7f3a9c01')).toBeTruthy()
    expect(within(visibleRow).getByRole('img', { name: shared.ratingAria('4.00') })).toBeTruthy()
    expect(within(visibleRow).getByText(shared.status.visible)).toBeTruthy()
    expect(within(visibleRow).getByText('2026-10-25 09:00:00')).toBeTruthy()

    const hiddenRow = rowOf('偶尔超时')
    expect(within(hiddenRow).getByText('7f3a9c22')).toBeTruthy()
    expect(within(hiddenRow).getByRole('img', { name: shared.ratingAria('2.00') })).toBeTruthy()
    expect(within(hiddenRow).getByText(shared.status.hidden)).toBeTruthy()
    expect(screen.getByText(page.list.hiddenNote)).toBeTruthy()
    expect(screen.getByText(page.list.count(2))).toBeTruthy()
    // 4 星评价高于阈值 3、隐藏评价不可移除：两行都没有移除按钮。
    expect(screen.queryByRole('button', { name: removal.actionLabel(1, '50 SC') })).toBeNull()
    expect(screen.queryByRole('button', { name: removal.actionLabel(2, '50 SC') })).toBeNull()
  })

  it('tells the seller when the listing has no reviews yet', async () => {
    rows = []
    renderPanel()

    expect(await screen.findByText(page.list.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.list.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.list.emptyNext)).toBeTruthy()
  })

  it('reports a load failure and recovers on retry', async () => {
    listFails = true
    rows = [sellerReview(1, { content: '重试成功' })]
    renderPanel()

    expect(await screen.findByText(page.list.loadError)).toBeTruthy()
    expect(screen.getByText(copy.pages.sellerCommon.errors.generic)).toBeTruthy()

    listFails = false
    fireEvent.click(screen.getByRole('button', { name: page.list.retry }))

    expect(await screen.findByText('重试成功')).toBeTruthy()
  })

  it('paginates recent reviews and requests the next page', async () => {
    rows = [1, 2, 3, 4, 5, 6].map((id) => sellerReview(id))
    renderPanel()

    expect(await screen.findByText('渠道评价 1')).toBeTruthy()
    expect(listCalls()[0]?.url).toContain('p=1&page_size=5')
    expect(screen.getByRole('button', { name: '下一页' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))

    expect(await screen.findByText('渠道评价 6')).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().some((call) => call.url.includes('p=2&page_size=5'))).toBe(true)
    })
  })

  it('shows the SC removal action only for visible reviews at or below the configured threshold', async () => {
    rows = [
      sellerReview(1, { rating: 2, content: '差评 A' }),
      sellerReview(2, { rating: 4, content: '好评 B' }),
      sellerReview(3, { rating: 1, content: '已隐藏差评 C', status: 'hidden' }),
      sellerReview(4, { rating: 3, content: '临界差评 D' }),
    ]
    renderPanel()

    expect(await screen.findByText('差评 A')).toBeTruthy()
    expect(calls.some((call) => call.url === '/api/channel-review/removal-config')).toBe(true)

    const firstRow = rowOf('差评 A')
    const firstButton = within(firstRow).getByRole('button', {
      name: removal.actionLabel(1, '50 SC'),
    })
    expect(firstButton.textContent).toContain(removal.action)
    expect(firstButton.textContent).toContain('（50 SC）')

    expect(
      within(rowOf('临界差评 D')).getByRole('button', {
        name: removal.actionLabel(4, '50 SC'),
      }),
    ).toBeTruthy()
    expect(
      within(rowOf('好评 B')).queryByRole('button', {
        name: removal.actionLabel(2, '50 SC'),
      }),
    ).toBeNull()
    expect(
      within(rowOf('已隐藏差评 C')).queryByRole('button', {
        name: removal.actionLabel(3, '50 SC'),
      }),
    ).toBeNull()
    expect(screen.getByRole('columnheader', { name: page.list.columns.actions })).toBeTruthy()
  })

  it('hides the removal entry when the cost is 0', async () => {
    removalConfig = { sc_remove_bad_cost: 0, bad_rating_threshold: 3 }
    rows = [sellerReview(1, { rating: 1, content: '差评 A' })]
    renderPanel()

    expect(await screen.findByText('差评 A')).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: removal.actionLabel(1, '0 SC') }),
    ).toBeNull()
    expect(screen.queryByRole('columnheader', { name: page.list.columns.actions })).toBeNull()
  })

  it('fails closed when the removal config cannot be loaded', async () => {
    configFails = true
    rows = [sellerReview(1, { rating: 1, content: '差评 A' })]
    renderPanel()

    expect(await screen.findByText('差评 A')).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: removal.actionLabel(1, '50 SC') }),
    ).toBeNull()
    expect(screen.queryByText(removal.action)).toBeNull()
  })

  it('fails closed when the removal config shape is invalid', async () => {
    removalConfig = { sc_remove_bad_cost: 50 }
    rows = [sellerReview(1, { rating: 1, content: '差评 A' })]
    renderPanel()

    expect(await screen.findByText('差评 A')).toBeTruthy()
    expect(screen.queryByText(removal.action)).toBeNull()
  })

  it('confirms with the cost and hide effects, then toasts and refreshes the list', async () => {
    rows = [
      sellerReview(1, { rating: 2, content: '差评 A' }),
      sellerReview(2, { rating: 4, content: '好评 B' }),
    ]
    renderPanel()

    fireEvent.click(
      await screen.findByRole('button', { name: removal.actionLabel(1, '50 SC') }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(removal.confirmTitle('50 SC'))).toBeTruthy()
    const description = removal.confirmLead('50 SC', 3)
    expect(within(dialog).getByText(description)).toBeTruthy()
    expect(description).toContain('50 SC')
    expect(description).toContain('不退还')
    expect(description).toContain('隐藏')
    expect(description).toContain('公开评分')
    expect(description).toContain('不高于 3 星')
    expect(description).toContain('仅可移除一次')
    // 确认前不会发移除请求。
    expect(removalPostCalls()).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: removal.confirm }))

    await waitFor(() =>
      expect(removalPostCalls().map((call) => call.url)).toContain(
        '/api/channel-review/reviews/1/remove-sc',
      ),
    )
    expect(await screen.findByText(removal.success)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => {
      const updatedRow = rowOf('差评 A')
      expect(within(updatedRow).getByText(shared.status.hidden)).toBeTruthy()
    })
    expect(
      screen.queryByRole('button', { name: removal.actionLabel(1, '50 SC') }),
    ).toBeNull()
    // 列表被失效后重新拉取。
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))
    // 好评行保持不变。
    expect(within(rowOf('好评 B')).getByText(shared.status.visible)).toBeTruthy()
  })

  it('disables the row and dialog actions while the removal is in flight', async () => {
    rows = [sellerReview(1, { rating: 2, content: '差评 A' })]
    let release: (response: Response) => void = () => {}
    pendingRemoval = new Promise<Response>((resolve) => {
      release = resolve
    })
    renderPanel()

    const rowButton = await screen.findByRole('button', {
      name: removal.actionLabel(1, '50 SC'),
    })
    fireEvent.click(rowButton)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: removal.confirm }))

    const confirmButton = within(dialog).getByRole('button', { name: removal.confirm })
    await waitFor(() => expect(confirmButton.getAttribute('aria-busy')).toBe('true'))
    expect((confirmButton as HTMLButtonElement).disabled).toBe(true)
    expect(
      (within(dialog).getByRole('button', { name: removal.cancel }) as HTMLButtonElement).disabled,
    ).toBe(true)
    // 弹窗打开时背景内容对无障碍树隐藏，直接检查打开前拿到的行内按钮引用。
    expect((rowButton as HTMLButtonElement).disabled).toBe(true)

    release(
      jsonResponse({
        success: true,
        data: {
          review: { ...rows[0], status: 'hidden' },
          balance: 10,
          cost: 50,
        },
      }),
    )

    expect(await screen.findByText(removal.success)).toBeTruthy()
  })

  describe('removal failures', () => {
    const cases: Array<{
      name: string
      status: number
      message: string
      code?: string
      expected: string
      insufficient?: boolean
    }> = [
      {
        name: 'disabled feature',
        status: 400,
        message: 'SC review removal is not enabled',
        expected: removal.errors.disabled,
      },
      {
        name: 'review not bad',
        status: 400,
        message: 'Only bad reviews can be removed with SC',
        expected: removal.errors.notBad,
      },
      {
        name: 'self review',
        status: 400,
        message: 'Cannot remove your own review',
        expected: removal.errors.selfRemoval,
      },
      {
        name: 'missing review',
        status: 404,
        message: 'Review not found',
        expected: removal.errors.notFound,
      },
      {
        name: 'already removed',
        status: 409,
        message: 'Review has already been removed',
        expected: removal.errors.alreadyRemoved,
      },
      {
        name: 'insufficient SC',
        status: 402,
        message: 'Insufficient sharer credits for this review removal.',
        code: 'insufficient_sc',
        expected: removal.errors.insufficientSC,
        insufficient: true,
      },
      {
        name: 'invalid review id',
        status: 400,
        message: 'Invalid review ID',
        expected: removal.errors.invalidReview,
      },
      {
        name: 'backend failure',
        status: 500,
        message: 'Failed to remove review with SC',
        expected: removal.errors.serviceUnavailable,
      },
      {
        name: 'unknown failure',
        status: 500,
        message: 'something unexpected',
        expected: removal.errors.generic,
      },
    ]

    it.each(cases)(
      'keeps the dialog open and translates $name into Chinese',
      async ({ status, message, code, expected, insufficient }) => {
        rows = [sellerReview(1, { rating: 2, content: '差评 A' })]
        removalFailure = {
          status,
          body: { success: false, message, ...(code ? { code } : {}) },
        }
        renderPanel()

        fireEvent.click(
          await screen.findByRole('button', { name: removal.actionLabel(1, '50 SC') }),
        )
        const dialog = await screen.findByRole('dialog')
        fireEvent.click(within(dialog).getByRole('button', { name: removal.confirm }))

        expect(await within(dialog).findByText(expected)).toBeTruthy()
        expect(removalPostCalls()).toHaveLength(1)
        expect(screen.getByRole('dialog')).toBeTruthy()
        expect(within(rowOf('差评 A')).getByText(shared.status.visible)).toBeTruthy()

        const link = within(dialog).queryByRole('link', { name: removal.goScShop })
        if (insufficient) {
          expect(link?.getAttribute('href')).toBe('/console/sc-shop')
          expect(within(dialog).getByText(removal.insufficientHint)).toBeTruthy()
        } else {
          expect(link).toBeNull()
        }
      },
    )
  })
})
