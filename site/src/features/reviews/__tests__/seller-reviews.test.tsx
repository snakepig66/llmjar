import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'

import { SellerListingReviewsPanel } from '../components/SellerListingReviewsPanel'

const page = copy.pages.sellerListingEdit.reviews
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
  url: string
}

let calls: RecordedCall[] = []
let handler: (url: string) => Response

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  calls.push({ url })
  return handler(url)
})

beforeEach(() => {
  calls = []
  handler = (url) => {
    if (url.startsWith('/api/marketplace/seller/listings/7/reviews')) {
      return jsonResponse({
        success: true,
        data: { page: 1, page_size: 5, total: 1, items: [sellerReview(1)] },
      })
    }
    return jsonResponse({ success: false, message: 'not found' }, 404)
  }
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <SellerListingReviewsPanel listingId={7} />
    </QueryClientProvider>,
  )
}

describe('SellerListingReviewsPanel', () => {
  it('renders buyer code, rating, content, status and time for visible and hidden reviews', async () => {
    handler = () =>
      jsonResponse({
        success: true,
        data: {
          page: 1,
          page_size: 5,
          total: 2,
          items: [
            sellerReview(1, { content: '响应很快，稳定' }),
            sellerReview(2, {
              rating: 2,
              content: '偶尔超时',
              status: 'hidden',
              buyer_code: '7f3a9c22',
              created_at: '2026-10-24T10:00:00+08:00',
            }),
          ],
        },
      })
    renderPanel()

    expect(await screen.findByText('响应很快，稳定')).toBeTruthy()
    const visibleRow = screen.getByText('响应很快，稳定').closest('tr')
    expect(visibleRow).toBeTruthy()
    expect(within(visibleRow!).getByText('7f3a9c01')).toBeTruthy()
    expect(within(visibleRow!).getByRole('img', { name: shared.ratingAria('4.00') })).toBeTruthy()
    expect(within(visibleRow!).getByText(shared.status.visible)).toBeTruthy()
    expect(within(visibleRow!).getByText('2026-10-25 09:00:00')).toBeTruthy()

    const hiddenRow = screen.getByText('偶尔超时').closest('tr')
    expect(hiddenRow).toBeTruthy()
    expect(within(hiddenRow!).getByText('7f3a9c22')).toBeTruthy()
    expect(within(hiddenRow!).getByRole('img', { name: shared.ratingAria('2.00') })).toBeTruthy()
    expect(within(hiddenRow!).getByText(shared.status.hidden)).toBeTruthy()
    expect(screen.getByText(page.list.hiddenNote)).toBeTruthy()
    expect(screen.getByText(page.list.count(2))).toBeTruthy()
  })

  it('tells the seller when the listing has no reviews yet', async () => {
    handler = () =>
      jsonResponse({
        success: true,
        data: { page: 1, page_size: 5, total: 0, items: [] },
      })
    renderPanel()

    expect(await screen.findByText(page.list.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.list.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.list.emptyNext)).toBeTruthy()
  })

  it('reports a load failure and recovers on retry', async () => {
    let fail = true
    handler = () => {
      if (fail) return jsonResponse({ success: false, message: 'failed to query reviews' }, 500)
      return jsonResponse({
        success: true,
        data: { page: 1, page_size: 5, total: 1, items: [sellerReview(1, { content: '重试成功' })] },
      })
    }
    renderPanel()

    expect(await screen.findByText(page.list.loadError)).toBeTruthy()
    expect(screen.getByText(copy.pages.sellerCommon.errors.generic)).toBeTruthy()

    fail = false
    fireEvent.click(screen.getByRole('button', { name: page.list.retry }))

    expect(await screen.findByText('重试成功')).toBeTruthy()
  })

  it('paginates recent reviews and requests the next page', async () => {
    handler = (url) => {
      const params = new URL(url, 'http://localhost').searchParams
      const pageNo = Number(params.get('p') ?? 1)
      if (pageNo === 2) {
        return jsonResponse({
          success: true,
          data: {
            page: 2,
            page_size: 5,
            total: 6,
            items: [sellerReview(6, { content: '第二页的渠道评价' })],
          },
        })
      }
      return jsonResponse({
        success: true,
        data: {
          page: 1,
          page_size: 5,
          total: 6,
          items: [1, 2, 3, 4, 5].map((id) => sellerReview(id)),
        },
      })
    }
    renderPanel()

    expect(await screen.findByText('渠道评价 1')).toBeTruthy()
    expect(calls[0]?.url).toContain('p=1&page_size=5')
    expect(screen.getByRole('button', { name: '下一页' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))

    expect(await screen.findByText('第二页的渠道评价')).toBeTruthy()
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('p=2&page_size=5'))).toBe(true)
    })
  })
})
