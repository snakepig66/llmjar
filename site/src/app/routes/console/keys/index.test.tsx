import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import { KeysPage } from './index'

const clipboardMocks = vi.hoisted(() => ({
  writeClipboard: vi.fn(async () => true),
}))

vi.mock('@/lib/clipboard', () => ({ writeClipboard: clipboardMocks.writeClipboard }))

const now = Math.floor(Date.now() / 1000)

function token(overrides: Record<string, unknown>) {
  return {
    id: 1,
    user_id: 1,
    key: 'sk-masked-1',
    status: 1,
    name: 'soon-key',
    created_time: now - 86400,
    accessed_time: now,
    expired_time: now + 2 * 86400,
    remain_quota: 1_000_000,
    unlimited_quota: false,
    model_limits_enabled: false,
    model_limits: '',
    allow_ips: '203.0.113.10',
    used_quota: 0,
    group: '',
    cross_group_retry: false,
    ...overrides,
  }
}

const tokens = [
  token({ id: 1, name: 'soon-key', expired_time: now + 2 * 86400 }),
  token({ id: 2, name: 'dead-key', status: 3, expired_time: now - 86400 }),
  token({ id: 3, name: 'later-key', expired_time: now + 10 * 86400 }),
]

const pref = (tokenId: number) => ({
  token_id: tokenId,
  strategy: 'balanced',
  model_scope: 'all',
  price_cap_milli: 0,
  prefer_seller_ids: [],
  block_seller_ids: [],
  only_seller_id: 0,
  allow_fallback: false,
  rpm: 0,
  official_only: false,
  models: [],
})

let extendedBody: Record<string, unknown> | null = null
let serverTokens = [...tokens]
let batchDeleteIds: number[][] = []
let batchKeyIds: number[][] = []
let failBatchCopy = false
let failBatchDelete = false

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  if (url.startsWith('/api/token/?') || url === '/api/token/') {
    return jsonResponse({
      success: true,
      data: {
        page: 1,
        page_size: 100,
        total: serverTokens.length,
        items: serverTokens,
      },
    })
  }
  if (url === '/api/token/batch' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as { ids: number[] }
    batchDeleteIds.push(body.ids)
    if (failBatchDelete) {
      return jsonResponse({ success: false, message: '删除失败' })
    }
    const removed = serverTokens.filter((item) => body.ids.includes(item.id))
    serverTokens = serverTokens.filter((item) => !body.ids.includes(item.id))
    return jsonResponse({ success: true, data: removed.length })
  }
  if (url === '/api/token/batch/keys' && init?.method === 'POST') {
    const body = JSON.parse(String(init.body)) as { ids: number[] }
    batchKeyIds.push(body.ids)
    if (failBatchCopy) {
      return jsonResponse({ success: false, message: '批量读取失败' })
    }
    // Return more keys than requested to prove the client only renders the
    // selected tokens (the real endpoint only returns requested owned ids).
    const keys: Record<string, string> = {}
    for (const item of serverTokens) keys[String(item.id)] = `sk-full-${item.id}`
    return jsonResponse({ success: true, data: { keys } })
  }
  if (url.startsWith('/api/marketplace/key/pref')) {
    const tokenId = Number(new URL(url, 'http://localhost').searchParams.get('token_id'))
    return jsonResponse({ success: true, data: pref(tokenId) })
  }
  if (url.startsWith('/api/marketplace/key/token') && init?.method === 'PUT') {
    extendedBody = JSON.parse(String(init.body)) as Record<string, unknown>
    return jsonResponse({
      success: true,
      data: {
        expired_time: extendedBody.expired_time,
        allow_ips: extendedBody.allow_ips,
      },
    })
  }
  if (url.startsWith('/api/marketplace/key') && init?.method === 'POST') {
    return jsonResponse({
      success: true,
      data: { id: 9, name: 'Key 9', key: 'sk-new', model_scope: 'all', models: [], strategy: 'balanced' },
    })
  }
  if (url.startsWith('/api/marketplace/square/models')) {
    return jsonResponse({ success: true, data: [] })
  }
  if (url.startsWith('/api/marketplace/vendors')) {
    return jsonResponse({ success: true, data: [] })
  }
  return jsonResponse({ success: false, message: 'not found' })
})

beforeEach(() => {
  extendedBody = null
  serverTokens = [...tokens]
  batchDeleteIds = []
  batchKeyIds = []
  failBatchCopy = false
  failBatchDelete = false
  clipboardMocks.writeClipboard.mockClear()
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
  const rootRoute = createRootRoute()
  const listRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/console/keys',
    component: KeysPage,
  })
  const detailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/console/keys/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([listRoute, detailRoute]),
    history: createMemoryHistory({ initialEntries: ['/console/keys'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('keys page expiry UX', () => {
  it('shows one banner for the soonest key and greys expired rows', async () => {
    renderPage()

    expect(await screen.findByText('soon-key')).toBeTruthy()
    expect(screen.getAllByText('Key 即将到期')).toHaveLength(1)
    const bannerLink = screen.getByRole('link', { name: '去延长' })
    expect(bannerLink.getAttribute('href')).toBe('/console/keys/1')
    expect(screen.getByText(/later-key/)).toBeTruthy()

    const deadRow = screen.getByText('dead-key').closest('[data-testid="key-card"]')
    expect(deadRow?.className).toContain('opacity-60')
    const liveRow = screen.getByText('soon-key').closest('[data-testid="key-card"]')
    expect(liveRow?.className).not.toContain('opacity-60')

    // Only the expired row offers extending.
    expect(screen.getAllByRole('button', { name: '延长' })).toHaveLength(1)
  })

  it('extends an expired key with a new expiry and reuses the IP whitelist', async () => {
    renderPage()
    expect(await screen.findByText('dead-key')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '延长' }))
    const future = new Date(Date.now() + 5 * 86400 * 1000)
    const pad = (value: number) => String(value).padStart(2, '0')
    const localValue = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}T${pad(future.getHours())}:${pad(future.getMinutes())}`
    fireEvent.change(screen.getByLabelText('新的过期时间'), {
      target: { value: localValue },
    })

    fireEvent.click(screen.getByRole('button', { name: '保存新有效期' }))

    await waitFor(() => expect(extendedBody).not.toBeNull())
    expect(extendedBody?.token_id).toBe(2)
    expect(extendedBody?.expired_time).toBe(Math.floor(new Date(localValue).getTime() / 1000))
    expect(extendedBody?.allow_ips).toBe('203.0.113.10')
    expect(await screen.findByText('有效期已延长')).toBeTruthy()
  })
})

describe('keys page batch actions', () => {
  it('selects all keys, reflects partial selection, and clears the selection', async () => {
    renderPage()
    expect(await screen.findByText('soon-key')).toBeTruthy()

    const selectAll = screen.getByLabelText('全选') as HTMLInputElement
    const soonCheckbox = screen.getByLabelText('选择 soon-key') as HTMLInputElement
    const deadCheckbox = screen.getByLabelText('选择 dead-key') as HTMLInputElement
    const laterCheckbox = screen.getByLabelText('选择 later-key') as HTMLInputElement

    expect(selectAll.checked).toBe(false)
    expect(screen.getByText('勾选 Key 后可批量查看或删除。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '批量复制 Key' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: '批量删除' }).hasAttribute('disabled')).toBe(true)

    fireEvent.click(selectAll)
    expect(soonCheckbox.checked).toBe(true)
    expect(deadCheckbox.checked).toBe(true)
    expect(laterCheckbox.checked).toBe(true)
    expect(screen.getByText('已选 3 个')).toBeTruthy()

    fireEvent.click(laterCheckbox)
    expect(laterCheckbox.checked).toBe(false)
    expect(selectAll.checked).toBe(false)
    expect(selectAll.indeterminate).toBe(true)
    expect(screen.getByText('已选 2 个')).toBeTruthy()

    fireEvent.click(selectAll)
    expect(laterCheckbox.checked).toBe(true)
    expect(screen.getByText('已选 3 个')).toBeTruthy()

    fireEvent.click(selectAll)
    expect(soonCheckbox.checked).toBe(false)
    expect(deadCheckbox.checked).toBe(false)
    expect(laterCheckbox.checked).toBe(false)
    expect(screen.getByText('勾选 Key 后可批量查看或删除。')).toBeTruthy()
  })

  it('batch deletes selected keys after confirmation and refreshes the list', async () => {
    renderPage()
    expect(await screen.findByText('soon-key')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('选择 soon-key'))
    fireEvent.click(screen.getByLabelText('选择 later-key'))
    expect(screen.getByText('已选 2 个')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '批量删除' }))
    expect(screen.getByText('删除所选的 2 个 API Key？')).toBeTruthy()
    expect(
      screen.getByText('删除后这些 Key 会立即失效且无法恢复，使用它们的请求会被拒绝。'),
    ).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(batchDeleteIds).toEqual([[1, 3]]))
    await waitFor(() => expect(screen.queryByText('soon-key')).toBeNull())
    expect(screen.queryByText('later-key')).toBeNull()
    expect(screen.getByText('dead-key')).toBeTruthy()
    expect(await screen.findByText('已删除 2 个 Key')).toBeTruthy()
    expect(screen.getByText('勾选 Key 后可批量查看或删除。')).toBeTruthy()
    expect((screen.getByLabelText('选择 dead-key') as HTMLInputElement).checked).toBe(false)
    const listCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).startsWith('/api/token/?'),
    )
    expect(listCalls.length).toBeGreaterThanOrEqual(2)
  })

  it('batch reveals only selected keys and copies them without persisting', async () => {
    renderPage()
    expect(await screen.findByText('soon-key')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('选择 soon-key'))
    fireEvent.click(screen.getByLabelText('选择 later-key'))
    fireEvent.click(screen.getByRole('button', { name: '批量复制 Key' }))
    await waitFor(() => expect(batchKeyIds).toEqual([[1, 3]]))

    expect(await screen.findByText('批量查看 Key（2 个）')).toBeTruthy()
    expect(screen.getByText('sk-full-1')).toBeTruthy()
    expect(screen.getByText('sk-full-3')).toBeTruthy()
    expect(screen.queryByText('sk-full-2')).toBeNull()
    expect(
      screen.getByText(
        '完整 Key 只在这里显示，关闭后不会保留；请只复制到可信的地方，不要截图或分享。',
      ),
    ).toBeTruthy()
    // A successful batch read clears the selection but keeps the dialog open.
    expect(screen.getByText('勾选 Key 后可批量查看或删除。')).toBeTruthy()
    expect((screen.getByLabelText('全选') as HTMLInputElement).checked).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '复制「soon-key」的 Key' }))
    await waitFor(() =>
      expect(clipboardMocks.writeClipboard).toHaveBeenCalledWith('sk-full-1'),
    )
    expect(await screen.findByText('已复制 Key')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '复制全部 Key' }))
    await waitFor(() =>
      expect(clipboardMocks.writeClipboard).toHaveBeenCalledWith('sk-full-1\nsk-full-3'),
    )
    expect(await screen.findByText('已复制全部 Key')).toBeTruthy()

    // Full keys stay in memory only; nothing reaches storage or the address.
    expect(JSON.stringify(window.localStorage)).not.toContain('sk-full')
    expect(window.location.href).not.toContain('sk-full')

    fireEvent.click(screen.getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByText('sk-full-1')).toBeNull())
  })

  it('shows a failure toast and keeps the selection when batch copy fails', async () => {
    failBatchCopy = true
    renderPage()
    expect(await screen.findByText('soon-key')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('选择 soon-key'))
    fireEvent.click(screen.getByRole('button', { name: '批量复制 Key' }))
    await waitFor(() => expect(batchKeyIds).toEqual([[1]]))
    expect(await screen.findByText('批量读取失败')).toBeTruthy()
    expect(screen.queryByText('批量查看 Key（1 个）')).toBeNull()
    expect((screen.getByLabelText('选择 soon-key') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('已选 1 个')).toBeTruthy()
    expect(
      screen.getByRole('button', { name: '批量复制 Key' }).hasAttribute('disabled'),
    ).toBe(false)
  })

  it('shows an error inside the confirmation dialog and keeps the selection when batch delete fails', async () => {
    failBatchDelete = true
    renderPage()
    expect(await screen.findByText('soon-key')).toBeTruthy()

    fireEvent.click(screen.getByLabelText('选择 soon-key'))
    fireEvent.click(screen.getByRole('button', { name: '批量删除' }))
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('删除失败')
    expect(screen.getByText('删除所选的 1 个 API Key？')).toBeTruthy()
    expect((screen.getByLabelText('选择 soon-key') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText('已选 1 个')).toBeTruthy()
    expect(serverTokens).toHaveLength(3)
    expect(screen.queryByText('已删除 1 个 Key')).toBeNull()
  })
})
