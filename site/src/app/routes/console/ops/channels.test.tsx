import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import { Route } from './channels'

const ChannelsComponent = Route.options.component!

const channels = [
  {
    id: 7,
    type: 1,
    key: '',
    name: 'OpenAI 主渠道',
    status: 1,
    base_url: 'https://api.openai.com',
    models: 'gpt-4o,gpt-4o-mini',
    model_mapping: null,
    group: 'default',
    priority: 10,
    weight: 0,
    response_time: 321,
    test_time: 1767225600,
    test_model: null,
    created_time: 1767225600,
    tag: null,
    setting: '{"proxy":""}',
    other: '',
    settings: '',
    remark: null,
  },
  {
    id: 8,
    type: 14,
    key: '',
    name: 'Claude 备用',
    status: 3,
    base_url: 'https://api.anthropic.com',
    models: 'claude-3-5-sonnet',
    model_mapping: null,
    group: 'default',
    priority: 0,
    weight: 0,
    response_time: 0,
    test_time: 0,
    test_model: null,
    created_time: 1767225600,
    tag: null,
    setting: '',
    other: '',
    settings: '',
    remark: null,
  },
]

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const calls: string[] = []
const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input)
  calls.push(url)
  if (url.includes('/api/channel/search') || url.includes('/api/channel')) {
    return jsonResponse({
      success: true,
      data: { items: channels, total: channels.length, page: 1, page_size: 20 },
    })
  }
  return jsonResponse({ success: false, message: 'not found' })
})

beforeEach(() => {
  window.localStorage.setItem(
    'token-market.auth.v1',
    JSON.stringify({
      accessToken: 'test-token',
      accessExpiresAt: 4102444800,
      sid: 'test-sid',
      user: { id: 1, username: 'root', role: 100 },
    })
  )
  calls.length = 0
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  vi.unstubAllGlobals()
})

function renderChannels() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  const rootRoute = createRootRoute()
  const channelsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/console/ops/channels',
    validateSearch: (search: Record<string, unknown>) => search,
    component: () => <ChannelsComponent />,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([channelsRoute]),
    history: createMemoryHistory({ initialEntries: ['/console/ops/channels'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>
  )
}

describe('native ops channels page', () => {
  it('renders the channel list from the native api client', async () => {
    renderChannels()

    expect(await screen.findByText('OpenAI 主渠道')).toBeTruthy()
    expect(screen.getByText('Claude 备用')).toBeTruthy()
    expect(calls.some((u) => u.includes('/api/channel'))).toBe(true)
    // The mp: seller-managed channels must never appear in the plaza view.
    expect(screen.queryByText('mp:deepseek:9')).toBeNull()
  })

  it('offers status toggles and batch actions', async () => {
    renderChannels()

    await screen.findByText('OpenAI 主渠道')
    expect(screen.getAllByText('启用').length).toBeGreaterThan(0)
    expect(screen.getByText('新建渠道')).toBeTruthy()
  })

  it('renders channels as cards instead of a table', async () => {
    renderChannels()

    await screen.findByText('OpenAI 主渠道')
    expect(screen.getAllByTestId('channel-card')).toHaveLength(2)
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getAllByRole('switch')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: '更多操作' })).toHaveLength(2)
  })
})
