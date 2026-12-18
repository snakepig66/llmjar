import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { BuyerReviewsPage } from '../BuyerReviewsPage'
import type { EligibleReviewListing, MyReview } from '../api'

const page = copy.pages.consoleReviews
const drawer = page.drawer
const errors = page.errors
const shared = copy.pages.reviews

function makeEligible(
  overrides: Partial<EligibleReviewListing> = {},
): EligibleReviewListing {
  return {
    listing_id: 7,
    model: 'deepseek-flash',
    vendor: 'deepseek',
    label: '主力渠道',
    success_count: 3,
    reviewed: false,
    ...overrides,
  }
}

function makeMine(overrides: Partial<MyReview> = {}): MyReview {
  return {
    id: 31,
    listing_id: 8,
    model: 'glm-4-plus',
    rating: 2,
    content: '不太稳定',
    images: [],
    status: 'hidden',
    created_at: '2026-10-24T09:00:00+08:00',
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
  body: Record<string, unknown> | null
}

let eligible: EligibleReviewListing[] = []
let mine: MyReview[] = []
let calls: RecordedCall[] = []
let postError: string | null = null
let postStatus = 400
let eligibleError = false

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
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

  if (method === 'GET' && parsed.pathname === '/api/marketplace/reviews/eligible') {
    if (eligibleError) {
      return jsonResponse({ success: false, message: 'failed to query reviews' }, 500)
    }
    return jsonResponse({ success: true, data: { items: eligible } })
  }

  if (method === 'GET' && parsed.pathname === '/api/marketplace/reviews/mine') {
    const pageNo = Number(parsed.searchParams.get('p') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 10)
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: mine.length,
        items: mine.slice((pageNo - 1) * pageSize, pageNo * pageSize),
      },
    })
  }

  if (method === 'POST' && parsed.pathname === '/api/marketplace/reviews') {
    if (postError) return jsonResponse({ success: false, message: postError }, postStatus)
    const inputBody = (body ?? {}) as {
      listing_id: number
      model: string
      rating: number
      content: string
      images: string[]
    }
    const existingIndex = mine.findIndex(
      (review) => review.listing_id === inputBody.listing_id,
    )
    const existing = existingIndex >= 0 ? mine[existingIndex] : null
    const now = '2026-10-25T12:00:00+08:00'
    const saved: MyReview = {
      id: existing?.id ?? 91,
      listing_id: inputBody.listing_id,
      model: inputBody.model,
      rating: inputBody.rating,
      content: inputBody.content,
      images: inputBody.images,
      status: existing?.status ?? 'visible',
      created_at: existing?.created_at ?? now,
      updated_at: now,
    }
    if (existing) {
      mine = mine.map((review, index) => (index === existingIndex ? saved : review))
    } else {
      mine = [saved, ...mine]
    }
    eligible = eligible.map((item) =>
      item.listing_id === inputBody.listing_id
        ? { ...item, reviewed: true, review_status: saved.status }
        : item,
    )
    return jsonResponse({ success: true, data: { created: !existing, review: saved } })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  eligible = [
    makeEligible(),
    makeEligible({
      listing_id: 8,
      model: 'glm-4-plus',
      vendor: 'zhipu',
      label: '',
      success_count: 1,
      reviewed: true,
      review_status: 'hidden',
    }),
  ]
  mine = [makeMine()]
  calls = []
  postError = null
  postStatus = 400
  eligibleError = false
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function callsTo(method: string, pathname: string): RecordedCall[] {
  return calls.filter(
    (call) =>
      call.method === method && new URL(call.url, 'http://localhost').pathname === pathname,
  )
}

function postReviewCalls(): RecordedCall[] {
  return callsTo('POST', '/api/marketplace/reviews')
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BuyerReviewsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function openCreateDrawer() {
  renderPage()
  const row = (await screen.findByText('主力渠道')).closest('tr')
  expect(row).toBeTruthy()
  fireEvent.click(within(row!).getByRole('button', { name: page.actions.write }))
  return screen.findByRole('dialog')
}

describe('BuyerReviewsPage', () => {
  it('renders eligible channels with review state and my reviews with rating and visibility', async () => {
    renderPage()

    const eligibleRow = (await screen.findByText('主力渠道')).closest('tr')
    expect(eligibleRow).toBeTruthy()
    expect(within(eligibleRow!).getByText('deepseek')).toBeTruthy()
    expect(within(eligibleRow!).getByText('3')).toBeTruthy()
    expect(within(eligibleRow!).getByText(page.status.unreviewed)).toBeTruthy()
    expect(within(eligibleRow!).getByRole('button', { name: page.actions.write })).toBeTruthy()

    const reviewedRow = (await screen.findByText(page.channelUnnamed)).closest('tr')
    expect(reviewedRow).toBeTruthy()
    expect(within(reviewedRow!).getByText('zhipu')).toBeTruthy()
    expect(within(reviewedRow!).getByText(page.status.reviewedHidden)).toBeTruthy()
    expect(within(reviewedRow!).getByRole('button', { name: page.actions.edit })).toBeTruthy()

    const mineRow = (await screen.findByText('不太稳定')).closest('tr')
    expect(mineRow).toBeTruthy()
    expect(within(mineRow!).getByText('#8')).toBeTruthy()
    expect(within(mineRow!).getByRole('img', { name: shared.ratingAria('2.00') })).toBeTruthy()
    expect(within(mineRow!).getByText(page.status.hidden)).toBeTruthy()
    expect(within(mineRow!).getByText('2026-10-24 10:00:00')).toBeTruthy()
    expect(callsTo('GET', '/api/marketplace/reviews/mine')[0]?.url).toContain(
      'p=1&page_size=10',
    )
  })

  it('shows both empty states when there is nothing to review or reviewed', async () => {
    eligible = []
    mine = []
    renderPage()

    expect(await screen.findByText(page.sections.eligible.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.sections.eligible.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.sections.mine.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.sections.mine.emptyReason)).toBeTruthy()
  })

  it('localizes an eligible load failure and recovers on retry', async () => {
    eligibleError = true
    renderPage()

    expect(await screen.findByText(copy.pages.consoleShared.errorTitle)).toBeTruthy()
    expect(screen.getByText(errors.serviceUnavailable)).toBeTruthy()

    eligibleError = false
    fireEvent.click(screen.getByRole('button', { name: copy.pages.consoleShared.retry }))

    expect(await screen.findByText('主力渠道')).toBeTruthy()
  })

  it('blocks oversized content and invalid or too many image links without posting', async () => {
    const dialog = await openCreateDrawer()
    expect(within(dialog).getByText(drawer.createTitle('deepseek-flash'))).toBeTruthy()

    fireEvent.change(screen.getByLabelText(drawer.content), {
      target: { value: '字'.repeat(1001) },
    })
    fireEvent.change(screen.getByLabelText(drawer.images), {
      target: {
        value: [
          'https://a.example/1.png',
          'https://a.example/2.png',
          'https://a.example/3.png',
          'https://a.example/4.png',
        ].join('\n'),
      },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: drawer.submit }))

    expect(await screen.findByText(errors.contentTooLong)).toBeTruthy()
    expect(screen.getByText(errors.imagesTooMany)).toBeTruthy()
    expect(postReviewCalls()).toHaveLength(0)

    fireEvent.change(screen.getByLabelText(drawer.content), {
      target: { value: '可以' },
    })
    fireEvent.change(screen.getByLabelText(drawer.images), {
      target: { value: 'http://insecure.example.com/a.png' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: drawer.submit }))

    expect(await screen.findByText(errors.imagesInvalid)).toBeTruthy()
    expect(postReviewCalls()).toHaveLength(0)
  })

  it('submits trimmed content, selected rating and https images, then refreshes and closes', async () => {
    const dialog = await openCreateDrawer()
    const ratingGroup = screen.getByRole('radiogroup', { name: drawer.ratingAria })
    expect(
      within(ratingGroup).getByRole('radio', { name: shared.rating(5) }).getAttribute('aria-checked'),
    ).toBe('true')
    fireEvent.click(within(ratingGroup).getByRole('radio', { name: shared.rating(3) }))

    fireEvent.change(screen.getByLabelText(drawer.content), {
      target: { value: '  稳定好用  ' },
    })
    fireEvent.change(screen.getByLabelText(drawer.images), {
      target: {
        value: ' https://cdn.example.com/a.png \n\nhttps://cdn.example.com/b.png ',
      },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: drawer.submit }))

    await waitFor(() => expect(postReviewCalls()).toHaveLength(1))
    expect(postReviewCalls()[0]?.body).toEqual({
      listing_id: 7,
      model: 'deepseek-flash',
      rating: 3,
      content: '稳定好用',
      images: ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png'],
    })
    expect(await screen.findByText(drawer.created)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    expect(await screen.findByText('稳定好用')).toBeTruthy()
    await waitFor(() => {
      expect(callsTo('GET', '/api/marketplace/reviews/eligible').length).toBeGreaterThanOrEqual(2)
      expect(callsTo('GET', '/api/marketplace/reviews/mine').length).toBeGreaterThanOrEqual(2)
    })
    expect(screen.getByRole('img', { name: shared.ratingAria('3.00') })).toBeTruthy()
    const refreshedRow = screen.getByText('主力渠道').closest('tr')
    expect(within(refreshedRow!).getByText(page.status.reviewed)).toBeTruthy()
  })

  it('edits an existing review with prefilled values and keeps the hidden status reported by the server', async () => {
    renderPage()
    const mineRow = (await screen.findByText('不太稳定')).closest('tr')
    expect(mineRow).toBeTruthy()
    fireEvent.click(within(mineRow!).getByRole('button', { name: page.actions.edit }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(drawer.editTitle('glm-4-plus'))).toBeTruthy()
    expect(screen.getByText(drawer.editHint)).toBeTruthy()
    expect((screen.getByLabelText(drawer.content) as HTMLTextAreaElement).value).toBe('不太稳定')
    expect((screen.getByLabelText(drawer.images) as HTMLTextAreaElement).value).toBe('')
    const ratingGroup = screen.getByRole('radiogroup', { name: drawer.ratingAria })
    expect(
      within(ratingGroup).getByRole('radio', { name: shared.rating(2) }).getAttribute('aria-checked'),
    ).toBe('true')

    fireEvent.click(within(ratingGroup).getByRole('radio', { name: shared.rating(4) }))
    fireEvent.change(screen.getByLabelText(drawer.content), {
      target: { value: '重新评价：好多了' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: drawer.submit }))

    await waitFor(() => expect(postReviewCalls()).toHaveLength(1))
    expect(postReviewCalls()[0]?.body).toEqual({
      listing_id: 8,
      model: 'glm-4-plus',
      rating: 4,
      content: '重新评价：好多了',
      images: [],
    })
    expect(await screen.findByText(drawer.updated)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    expect(await screen.findByText('重新评价：好多了')).toBeTruthy()
    const refreshedRow = screen.getByText('重新评价：好多了').closest('tr')
    expect(within(refreshedRow!).getByText(page.status.hidden)).toBeTruthy()
    expect(within(refreshedRow!).getByRole('img', { name: shared.ratingAria('4.00') })).toBeTruthy()
  })

  it('keeps the drawer open and maps a rejection error when submission fails', async () => {
    postError = 'only buyers with a successful request on this listing may review it'
    postStatus = 403
    const dialog = await openCreateDrawer()

    fireEvent.change(screen.getByLabelText(drawer.content), {
      target: { value: '第一次评价' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: drawer.submit }))

    expect(await screen.findByText(errors.notEligible)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect((screen.getByLabelText(drawer.content) as HTMLTextAreaElement).value).toBe(
      '第一次评价',
    )
    expect(postReviewCalls()).toHaveLength(1)
  })

  it('paginates my reviews and shows the next page', async () => {
    mine = Array.from({ length: 12 }, (_, index) =>
      makeMine({
        id: 100 + index,
        listing_id: 100 + index,
        model: 'deepseek-flash',
        rating: 5,
        content: `历史评价 ${index + 1}`,
        status: 'visible',
        updated_at: '2026-10-20T10:00:00+08:00',
      }),
    )
    renderPage()

    expect(await screen.findByText('历史评价 1')).toBeTruthy()
    expect(screen.getByText('第 1 / 2 页 · 共 12 条')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '下一页' }))

    await waitFor(() => {
      expect(
        callsTo('GET', '/api/marketplace/reviews/mine').some((call) => call.url.includes('p=2')),
      ).toBe(true)
    })
    expect(await screen.findByText('历史评价 11')).toBeTruthy()
    expect(screen.queryByText('历史评价 1')).toBeNull()
    expect(screen.getByText('第 2 / 2 页 · 共 12 条')).toBeTruthy()
  })
})
