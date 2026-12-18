import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { setUnauthorizedHandler } from '@/lib/api'
import { applyAuthBundle, clearSession, getSession } from '@/lib/session'

import { UnreadPinnedBanner } from '../UnreadPinnedBanner'

const text = copy.pinnedNotices
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000)

interface NoticeFixture {
  id: number
  content: string
  is_pinned: boolean
  updated_at: number
}

function makeNotice(overrides: Partial<NoticeFixture> = {}): NoticeFixture {
  return {
    id: 1,
    content: '置顶公告',
    is_pinned: true,
    updated_at: at('2026-12-19T10:00:00Z'),
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedRequest {
  method: string
  url: string
  body: Record<string, unknown> | null
}

let unread: NoticeFixture[] = []
let recorded: RecordedRequest[] = []
let failMarkRead = false
let failUnauthorized = false
let afterMarkRead: ((id: number) => void) | null = null

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  if (url === '/api/notices/unread-pinned' && method === 'GET') {
    if (failUnauthorized) {
      return jsonResponse({ success: false, message: 'Unauthorized, insufficient privileges' }, 401)
    }
    return jsonResponse({ success: true, data: unread })
  }
  if (url === '/api/user/auth/refresh' && method === 'POST') {
    return jsonResponse({ success: false, message: 'invalid refresh token' }, 401)
  }

  const markRead = url.match(/^\/api\/notices\/(\d+)\/pinned-read$/)
  if (markRead && method === 'POST') {
    let body: Record<string, unknown> | null = null
    try {
      body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
    } catch {
      body = null
    }
    recorded.push({ method, url, body })
    if (failMarkRead) return jsonResponse({ success: false, message: 'mark failed' }, 500)
    const id = Number(markRead[1])
    if (afterMarkRead) {
      afterMarkRead(id)
    } else {
      unread = unread.filter((item) => item.id !== id)
    }
    return jsonResponse({ success: true, data: null })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderBanner() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  const rootRoute = createRootRoute()
  const noticesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/notices',
    component: UnreadPinnedBanner,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([noticesRoute]),
    history: createMemoryHistory({ initialEntries: ['/notices'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  unread = []
  recorded = []
  failMarkRead = false
  failUnauthorized = false
  afterMarkRead = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  window.localStorage.clear()
  clearSession()
  applyAuthBundle({
    access_token: 'test-token',
    user: { id: 1, username: 'alice', role: 1 },
  })
})

afterEach(() => {
  cleanup()
  clearSession()
  window.localStorage.clear()
  vi.unstubAllGlobals()
})

describe('unread pinned notice banner', () => {
  it('never requests the authenticated endpoint for anonymous visitors', async () => {
    clearSession()
    unread = [makeNotice()]
    renderBanner()

    await act(async () => {})
    expect(screen.queryByRole('region', { name: text.region })).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('clears a stale session silently instead of redirecting when the endpoint answers 401', async () => {
    const unauthorized = vi.fn()
    const restore = setUnauthorizedHandler(unauthorized)
    try {
      failUnauthorized = true
      unread = [makeNotice()]
      renderBanner()

      await waitFor(() => expect(getSession()).toBeNull())
      expect(
        fetchMock.mock.calls.some(
          ([input]) => String(input) === '/api/notices/unread-pinned',
        ),
      ).toBe(true)
      expect(unauthorized).not.toHaveBeenCalled()
      expect(screen.queryByRole('region', { name: text.region })).toBeNull()
    } finally {
      setUnauthorizedHandler(restore)
    }
  })

  it('shows the latest unread pinned notice with count and links, then marks read on 知道了', async () => {
    unread = [
      makeNotice({ id: 101, content: '置顶公告一', updated_at: at('2026-12-19T10:00:00Z') }),
      makeNotice({ id: 102, content: '置顶公告二', updated_at: at('2026-12-18T10:00:00Z') }),
    ]
    renderBanner()

    const region = await screen.findByRole('region', { name: text.region })
    expect(within(region).getByText('置顶公告一')).toBeTruthy()
    expect(within(region).getByText(text.badge)).toBeTruthy()
    expect(within(region).getByText(text.moreCount(1))).toBeTruthy()
    expect(within(region).getByRole('link', { name: text.more }).getAttribute('href')).toBe(
      '/notices',
    )

    fireEvent.click(within(region).getByRole('button', { name: text.acknowledge }))

    await waitFor(() => expect(recorded).toHaveLength(1))
    expect(recorded[0]).toMatchObject({
      method: 'POST',
      url: '/api/notices/101/pinned-read',
      body: { updated_at: at('2026-12-19T10:00:00Z') },
    })
    await waitFor(() => expect(within(region).getByText('置顶公告二')).toBeTruthy())
    expect(within(region).queryByText('置顶公告一')).toBeNull()
    expect(within(region).queryByText(text.moreCount(1))).toBeNull()
  })

  it('marks the notice read when the close button is used', async () => {
    unread = [makeNotice({ id: 103, content: '可关闭公告' })]
    renderBanner()

    const region = await screen.findByRole('region', { name: text.region })
    fireEvent.click(within(region).getByRole('button', { name: text.close }))

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'POST')?.url).toBe(
        '/api/notices/103/pinned-read',
      ),
    )
    await waitFor(() => expect(screen.queryByRole('region', { name: text.region })).toBeNull())
  })

  it('keeps the banner with an inline error when reading fails, and recovers on retry', async () => {
    failMarkRead = true
    unread = [makeNotice({ id: 104, content: '失败公告' })]
    renderBanner()

    const region = await screen.findByRole('region', { name: text.region })
    fireEvent.click(within(region).getByRole('button', { name: text.acknowledge }))

    expect(await within(region).findByText(text.markReadFailed)).toBeTruthy()
    expect(within(region).getByRole('alert').textContent).toBe(text.markReadFailed)
    expect(within(region).getByText('失败公告')).toBeTruthy()

    failMarkRead = false
    fireEvent.click(within(region).getByRole('button', { name: text.acknowledge }))

    await waitFor(() =>
      expect(recorded.filter((request) => request.method === 'POST')).toHaveLength(2),
    )
    await waitFor(() => expect(screen.queryByRole('region', { name: text.region })).toBeNull())
  })

  it('shows the same notice again when its content and updated_at change after read', async () => {
    const previous = makeNotice({
      id: 105,
      content: '维护通知（旧版）',
      updated_at: at('2026-12-19T10:00:00Z'),
    })
    const updated = makeNotice({
      id: 105,
      content: '维护通知（更新版）',
      updated_at: at('2026-12-19T11:00:00Z'),
    })
    unread = [previous]
    afterMarkRead = () => {
      unread = [updated]
    }
    renderBanner()

    const region = await screen.findByRole('region', { name: text.region })
    expect(within(region).getByText('维护通知（旧版）')).toBeTruthy()

    fireEvent.click(within(region).getByRole('button', { name: text.acknowledge }))

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'POST')?.body).toEqual({
        updated_at: previous.updated_at,
      }),
    )
    expect(await screen.findByText('维护通知（更新版）')).toBeTruthy()
    expect(within(region).queryByText('维护通知（旧版）')).toBeNull()
  })
})
