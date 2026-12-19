import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { OpsReviewsPage } from '../OpsReviewsPage'
import type { AdminReview, ReviewStatus } from '../api'

const page = copy.pages.adminReviews
const shared = copy.pages.reviews
const adminErrors = copy.pages.adminCommon.errors

function makeReview(id: number, overrides: Partial<AdminReview> = {}): AdminReview {
  return {
    id,
    listing_id: 7,
    seller_id: 9,
    model: 'deepseek-flash',
    rating: 5,
    content: `审核评价 ${id}`,
    images: [],
    status: 'visible',
    buyer_code: `7f3a9c${String(id).padStart(2, '0')}`,
    created_at: '2026-10-24T10:00:00+08:00',
    updated_at: '2026-10-24T10:00:00+08:00',
    ...overrides,
  }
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
}

let reviews: AdminReview[] = []
let calls: RecordedCall[] = []
let loadError = false
let actionError: string | null = null
let actionStatus = 404

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const parsed = new URL(url, 'http://localhost')
  calls.push({ method, url })

  if (method === 'GET' && parsed.pathname === '/api/marketplace/admin/reviews') {
    if (loadError) {
      return jsonResponse({ success: false, message: 'failed to query reviews' }, 500)
    }
    const status = parsed.searchParams.get('status')
    const pageNo = Number(parsed.searchParams.get('p') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 10)
    const filtered = status
      ? reviews.filter((review) => review.status === status)
      : reviews
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: filtered.length,
        items: filtered.slice((pageNo - 1) * pageSize, pageNo * pageSize),
      },
    })
  }

  if (method === 'GET' && parsed.pathname === '/api/channel-review/config') {
    return jsonResponse({
      success: true,
      data: { sc_remove_bad_cost: 50, bad_rating_threshold: 3 },
    })
  }

  const match = parsed.pathname.match(/^\/api\/marketplace\/admin\/reviews\/(\d+)\/(hide|show)$/)
  if (method === 'POST' && match) {
    if (actionError) return jsonResponse({ success: false, message: actionError }, actionStatus)
    const id = Number(match[1])
    const status: ReviewStatus = match[2] === 'hide' ? 'hidden' : 'visible'
    let updated: AdminReview | null = null
    reviews = reviews.map((review) => {
      if (review.id !== id) return review
      updated = { ...review, status, updated_at: '2026-10-25T12:00:00+08:00' }
      return updated
    })
    if (!updated) return jsonResponse({ success: false, message: 'review not found' }, 404)
    return jsonResponse({ success: true, data: updated })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  reviews = [
    makeReview(1, { content: '很好' }),
    makeReview(2, {
      listing_id: 8,
      seller_id: 10,
      model: 'glm-4-plus',
      rating: 2,
      content: '不稳定',
      status: 'hidden',
      buyer_code: '7f3a9c22',
      created_at: '2026-10-23T08:00:00+08:00',
    }),
    makeReview(3, { content: '', buyer_code: '7f3a9c33' }),
  ]
  calls = []
  loadError = false
  actionError = null
  actionStatus = 404
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function adminGetCalls(): RecordedCall[] {
  return calls.filter(
    (call) =>
      call.method === 'GET' &&
      new URL(call.url, 'http://localhost').pathname === '/api/marketplace/admin/reviews',
  )
}

function actionCalls(): RecordedCall[] {
  return calls.filter(
    (call) =>
      call.method === 'POST' &&
      call.url.startsWith('/api/marketplace/admin/reviews/'),
  )
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <OpsReviewsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('OpsReviewsPage', () => {
  it('renders moderation rows and filters by status through the API', async () => {
    renderPage()

    expect(await screen.findByText('很好')).toBeTruthy()
    expect(screen.getByRole('heading', { name: page.title })).toBeTruthy()
    expect(screen.getByText(page.count(3))).toBeTruthy()

    const row = screen.getByText('很好').closest('tr')
    expect(row).toBeTruthy()
    expect(within(row!).getByText('#1')).toBeTruthy()
    expect(within(row!).getByText('#7')).toBeTruthy()
    expect(within(row!).getByText('#9')).toBeTruthy()
    expect(within(row!).getByText('deepseek-flash')).toBeTruthy()
    expect(within(row!).getByText('7f3a9c01')).toBeTruthy()
    expect(within(row!).getByRole('img', { name: shared.ratingAria('5.00') })).toBeTruthy()
    expect(within(row!).getByText(shared.status.visible)).toBeTruthy()
    expect(within(row!).getByText('2026-10-24 10:00:00')).toBeTruthy()
    expect(
      within(row!).getByRole('button', { name: page.actions.hideLabel(1) }),
    ).toBeTruthy()
    // 空内容回落到占位文案
    expect(screen.getByText(shared.noContent)).toBeTruthy()
    // 默认“全部”不带 status 参数
    expect(adminGetCalls()[0]?.url).not.toContain('status=')

    fireEvent.click(screen.getByRole('tab', { name: page.filters.hidden }))

    expect(await screen.findByText('不稳定')).toBeTruthy()
    expect(screen.queryByText('很好')).toBeNull()
    await waitFor(() => {
      expect(
        adminGetCalls().some((call) => call.url.includes('status=hidden&p=1&page_size=10')),
      ).toBe(true)
    })

    fireEvent.click(screen.getByRole('tab', { name: page.filters.visible }))

    expect(await screen.findByText('很好')).toBeTruthy()
    await waitFor(() => {
      expect(
        adminGetCalls().some((call) => call.url.includes('status=visible&p=1&page_size=10')),
      ).toBe(true)
    })
  })

  it('hides a visible review, toasts success, and refreshes the list', async () => {
    renderPage()
    await screen.findByText('很好')

    fireEvent.click(screen.getByRole('button', { name: page.actions.hideLabel(1) }))

    await waitFor(() =>
      expect(actionCalls().map((call) => call.url)).toContain(
        '/api/marketplace/admin/reviews/1/hide',
      ),
    )
    expect(await screen.findByText(page.toast.hidden)).toBeTruthy()
    await waitFor(() => {
      const row = screen.getByText('很好').closest('tr')
      expect(within(row!).getByText(shared.status.hidden)).toBeTruthy()
    })
    await waitFor(() => expect(adminGetCalls().length).toBeGreaterThanOrEqual(2))
  })

  it('restores a hidden review, toasts success, and refreshes the list', async () => {
    renderPage()
    await screen.findByText('不稳定')

    fireEvent.click(screen.getByRole('button', { name: page.actions.showLabel(2) }))

    await waitFor(() =>
      expect(actionCalls().map((call) => call.url)).toContain(
        '/api/marketplace/admin/reviews/2/show',
      ),
    )
    expect(await screen.findByText(page.toast.shown)).toBeTruthy()
    await waitFor(() => {
      const row = screen.getByText('不稳定').closest('tr')
      expect(within(row!).getByText(shared.status.visible)).toBeTruthy()
    })
    expect(adminGetCalls().length).toBeGreaterThanOrEqual(2)
  })

  it('shows a mapped error and keeps the row unchanged when moderation fails', async () => {
    actionError = 'review not found'
    renderPage()
    await screen.findByText('很好')

    fireEvent.click(screen.getByRole('button', { name: page.actions.hideLabel(1) }))

    expect(await screen.findByText(adminErrors.reviewNotFound)).toBeTruthy()
    expect(actionCalls()).toHaveLength(1)
    const row = screen.getByText('很好').closest('tr')
    expect(within(row!).getByText(shared.status.visible)).toBeTruthy()
    expect(
      within(row!).getByRole('button', { name: page.actions.hideLabel(1) }),
    ).toBeTruthy()
  })

  it('distinguishes the all-empty state from a filtered-empty state', async () => {
    reviews = []
    renderPage()

    expect(await screen.findByText(page.empty.title)).toBeTruthy()
    expect(screen.getByText(page.empty.reason)).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: page.filters.hidden }))

    expect(await screen.findByText(page.empty.filteredTitle)).toBeTruthy()
    expect(screen.getByText(page.empty.filteredReason)).toBeTruthy()
  })

  it('reports a load failure with a Chinese reason and recovers on retry', async () => {
    loadError = true
    renderPage()

    expect(await screen.findByText(copy.pages.adminCommon.loadError)).toBeTruthy()
    expect(screen.getByText(adminErrors.generic)).toBeTruthy()

    loadError = false
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))

    expect(await screen.findByText('很好')).toBeTruthy()
  })

  it('paginates the moderation list and requests the next page', async () => {
    reviews = Array.from({ length: 12 }, (_, index) =>
      makeReview(index + 1, { content: `分页评价 ${index + 1}` }),
    )
    renderPage()

    expect(await screen.findByText('分页评价 1')).toBeTruthy()
    expect(screen.getByText('第 1 / 2 页 · 共 12 条')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))

    expect(await screen.findByText('分页评价 11')).toBeTruthy()
    await waitFor(() => {
      expect(adminGetCalls().some((call) => call.url.includes('p=2&page_size=10'))).toBe(true)
    })
    expect(screen.queryByText('分页评价 1')).toBeNull()
    expect(screen.getByText('第 2 / 2 页 · 共 12 条')).toBeTruthy()
  })
})
