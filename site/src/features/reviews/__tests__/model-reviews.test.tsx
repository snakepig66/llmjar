import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'

import { ModelReviewsSection } from '../components/ModelReviewsSection'

const page = copy.pages.modelDetail.reviews
const shared = copy.pages.reviews

function review(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    model: 'deepseek-flash',
    rating: 4,
    content: `评价内容 ${id}`,
    images: [],
    buyer_code: `7f3a9c2${id}`,
    buyer_name: '匿名买家',
    created_at: '2026-10-25T09:00:00+08:00',
    updated_at: '2026-10-25T09:00:00+08:00',
    ...overrides,
  }
}

interface RecordedCall {
  url: string
  method: string
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function pageInfo(items: unknown[], total = items.length, pageNo = 1) {
  return { success: true, data: { page: pageNo, page_size: 5, total, items } }
}

let calls: RecordedCall[] = []
let handler: (url: string) => Response

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  calls.push({ url, method: init?.method ?? 'GET' })
  return handler(url)
})

beforeEach(() => {
  calls = []
  handler = (url) => {
    if (url.includes('/reviews')) {
      return jsonResponse(pageInfo([review(1), review(2, { buyer_code: 'abcdef12' })]))
    }
    return jsonResponse({ success: false, message: 'not found' }, 404)
  }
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
      <ModelReviewsSection model="deepseek-flash" />
    </QueryClientProvider>,
  )
}

describe('ModelReviewsSection', () => {
  it('renders anonymous buyer, rating, content, image link and time for public reviews', async () => {
    handler = (url) => {
      if (url.includes('/reviews')) {
        return jsonResponse(
          pageInfo([
            review(1, {
              content: '回答稳定，延迟很低',
              images: ['https://cdn.example.com/shot.png'],
            }),
            review(2, {
              rating: 5,
              content: '第二条评价',
              buyer_code: 'abcdef12',
              created_at: '2026-10-24T08:00:00+08:00',
              updated_at: '2026-10-24T08:00:00+08:00',
            }),
          ]),
        )
      }
      return jsonResponse({ success: false, message: 'not found' }, 404)
    }
    renderSection()

    expect(await screen.findByText('回答稳定，延迟很低')).toBeTruthy()
    expect(screen.getByRole('heading', { name: page.title })).toBeTruthy()
    expect(screen.getByText(page.count(2))).toBeTruthy()

    expect(screen.getAllByText(shared.anonymousBuyer)).toHaveLength(2)
    expect(screen.getByText(page.buyerCode('7f3a9c21'))).toBeTruthy()
    expect(screen.getByRole('img', { name: shared.ratingAria('4.00') })).toBeTruthy()
    expect(screen.getByRole('img', { name: shared.ratingAria('5.00') })).toBeTruthy()
    expect(screen.getByText('2026-10-25 09:00:00')).toBeTruthy()
    expect(screen.getByText('2026-10-24 08:00:00')).toBeTruthy()

    const imageLink = screen.getByRole('link')
    expect(imageLink.getAttribute('href')).toBe('https://cdn.example.com/shot.png')
    expect(screen.getByAltText(shared.imageAlt(1))).toBeTruthy()
    expect(screen.getByText(page.buyerCode('abcdef12'))).toBeTruthy()
    expect(screen.getByText('第二条评价')).toBeTruthy()
  })

  it('shows the empty state when the model has no visible reviews', async () => {
    handler = () => jsonResponse(pageInfo([], 0))
    renderSection()

    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.count(0))).toBeTruthy()
  })

  it('reports a load failure and recovers when retry succeeds', async () => {
    let fail = true
    handler = () => {
      if (fail) return jsonResponse({ success: false, message: 'failed to query reviews' }, 500)
      return jsonResponse(pageInfo([review(1, { content: '重试后的评价' })]))
    }
    renderSection()

    expect(await screen.findByText(page.loadError)).toBeTruthy()
    expect(screen.getByText(page.loadErrorReason)).toBeTruthy()

    fail = false
    fireEvent.click(screen.getByRole('button', { name: copy.actions.retry }))

    expect(await screen.findByText('重试后的评价')).toBeTruthy()
  })

  it('paginates the public review list and requests the next page', async () => {
    handler = (url) => {
      const params = new URL(url, 'http://localhost').searchParams
      const pageNo = Number(params.get('p') ?? 1)
      if (pageNo === 2) {
        return jsonResponse(pageInfo([review(6, { content: '第二页评价' })], 6, 2))
      }
      return jsonResponse(
        pageInfo(
          [1, 2, 3, 4, 5].map((id) => review(id)),
          6,
        ),
      )
    }
    renderSection()

    expect(await screen.findByText('评价内容 1')).toBeTruthy()
    expect(calls[0]?.url).toContain('p=1&page_size=5')
    expect(screen.getByRole('button', { name: '下一页' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))

    expect(await screen.findByText('第二页评价')).toBeTruthy()
    await waitFor(() => {
      expect(calls.some((call) => call.url.includes('p=2&page_size=5'))).toBe(true)
    })
    expect(screen.queryByText('评价内容 1')).toBeNull()
  })
})
