import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'

import { NoticesPage } from '../NoticesPage'

const page = copy.pages.notices
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000)

interface NoticeFixture {
  id: number
  content: string
  is_pinned: boolean
  updated_at: number
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let remote: NoticeFixture[] = []
let failLoad = false
let gate: Promise<void> | null = null

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url === '/api/notices') {
    if (gate) await gate
    if (failLoad) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({ success: true, data: remote })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <NoticesPage />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  remote = []
  failLoad = false
  gate = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('/notices public page', () => {
  it('lists pinned notices first then newest, preserving line breaks and literal markup safely', async () => {
    remote = [
      {
        id: 1,
        content: '较早的公告',
        is_pinned: false,
        updated_at: at('2026-12-01T08:00:00Z'),
      },
      {
        id: 2,
        content: '新的公告\n第二行',
        is_pinned: false,
        updated_at: at('2026-12-08T00:00:00Z'),
      },
      {
        id: 3,
        content: '<img src=x onerror="alert(1)">\n<script>alert(2)</script>',
        is_pinned: true,
        updated_at: at('2026-11-01T00:00:00Z'),
      },
    ]
    const { container } = renderPage()

    const list = await screen.findByRole('list', { name: page.aria })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0].textContent).toContain('<img src=x onerror="alert(1)">')
    expect(items[0].textContent).toContain('<script>alert(2)</script>')
    expect(items[1].textContent).toContain('新的公告')
    expect(items[2].textContent).toContain('较早的公告')

    expect(within(items[0]).getByText(page.pinned)).toBeTruthy()
    expect(within(items[1]).queryByText(page.pinned)).toBeNull()
    expect(screen.getByText(page.count(3))).toBeTruthy()

    // Operator-authored HTML is text, never DOM.
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('script')).toBeNull()

    const lineBreaks = within(items[1]).getByText(
      (_, element) => element?.tagName === 'P' && element.textContent === '新的公告\n第二行',
    )
    expect(lineBreaks.className).toContain('whitespace-pre-wrap')
  })

  it('shows the empty state when the public list has no notices', async () => {
    remote = []
    renderPage()

    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.emptyNext)).toBeTruthy()
  })

  it('shows the loading state until the first response arrives', async () => {
    remote = [
      {
        id: 1,
        content: '加载完成的公告',
        is_pinned: false,
        updated_at: at('2026-12-10T00:00:00Z'),
      },
    ]
    let release!: () => void
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
    renderPage()

    expect(await screen.findByRole('status', { name: page.loading })).toBeTruthy()
    gate = null
    release()

    expect(await screen.findByText('加载完成的公告')).toBeTruthy()
    expect(screen.queryByRole('status', { name: page.loading })).toBeNull()
  })

  it('shows the error state and recovers after retrying', async () => {
    failLoad = true
    remote = [
      {
        id: 1,
        content: '重试后返回的公告',
        is_pinned: false,
        updated_at: at('2026-12-10T00:00:00Z'),
      },
    ]
    renderPage()

    expect(await screen.findByText(page.errorTitle)).toBeTruthy()
    expect(screen.getByText(page.errorReason)).toBeTruthy()

    failLoad = false
    fireEvent.click(screen.getByRole('button', { name: copy.actions.retry }))

    expect(await screen.findByText('重试后返回的公告')).toBeTruthy()
    expect(screen.queryByText(page.errorTitle)).toBeNull()
  })
})
