import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import { GatewayContent } from './gateway'

const payload = {
  quota: { daily: 13, weekly: 9, overage: -8935050, reset: 1795939200, plan: 'Pro' },
  channel: { status: 1, base_url: 'http://127.0.0.1:3003', upstream: 'swe-2-1-high' },
  health: { status: 'ok', accounts: { total: 1, active: 1 }, version: '4.0.2' },
  requests: [
    { t: 1795926981, model: 'swe-2.1', sec: 5, stream: true, quota: 44, pt: 177, ct: 53 },
  ],
  free: ['swe-2-1-low', 'swe-2-1-high'],
  gateways: [
    { id: 53, name: 'devin', type: 1, base_url: 'http://127.0.0.1:3003', models: 'swe-2.1', status: 1, probe: { ok: true, code: 401, ms: 4 } },
    { id: 50, name: '天翼云', type: 1, base_url: 'https://eaichat.ctyun.cn/ai/platform/v2/cp', models: 'glm-5.3-flash', status: 3, probe: { ok: true, code: 404, ms: 1901 } },
    { id: 51, name: 'share ds4.1', type: 1, base_url: 'https://sharellm.net', models: '', status: 2, probe: { ok: false, code: 0, ms: 12, error: 'timeout' } },
  ],
  services: [
    { name: 'WindsurfAPI', ok: true, detail: '账号 1/1 · v4.0.2' },
    { name: 'magpie-gateway', ok: true, detail: 'HTTP 200 · 5ms' },
    { name: 'llmjar', ok: true, detail: '本机 :3000' },
  ],
}

const switchBody = { ok: true, channel: { status: 1, upstream: 'swe-2-1-low' } }

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

let posted: string[] = []
let statusPayload: unknown = payload
const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  if (url.startsWith('/api/devin-gateway/status')) {
    return jsonResponse({ success: true, data: statusPayload })
  }
  if (url.startsWith('/api/devin-gateway/switch')) {
    posted.push(String(init?.body ?? ''))
    return jsonResponse({ success: true, data: switchBody })
  }
  return jsonResponse({ success: false, message: 'not found' })
})

beforeEach(() => {
  posted = []
  statusPayload = payload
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
  const gatewayRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/console/ops/gateway',
    component: GatewayContent,
  })
  const channelsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/console/ops/channels',
    validateSearch: (search: Record<string, unknown>) => search,
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([gatewayRoute, channelsRoute]),
    history: createMemoryHistory({ initialEntries: ['/console/ops/gateway'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('admin built-in gateway page', () => {
  it('shows quota, service status and recent requests', async () => {
    renderPage()

    expect(await screen.findByText('13%')).toBeTruthy()
    expect(screen.getByText('9%')).toBeTruthy()
    expect(screen.getByText('-$8.94')).toBeTruthy()
    expect(screen.getByText('内置网关')).toBeTruthy()
    expect(screen.getAllByText('swe-2.1').length).toBeGreaterThan(0)
    expect(screen.getByText('WindsurfAPI')).toBeTruthy()
    expect(screen.getByText('magpie-gateway')).toBeTruthy()
    expect(screen.getByText('账号 1/1 · v4.0.2')).toBeTruthy()
  })

  it('groups model switching, quota and service health in one operations panel', async () => {
    renderPage()

    const overview = await screen.findByRole('region', { name: '运行概览' })
    expect(within(overview).getByLabelText('上游模型')).toBeTruthy()
    expect(within(overview).getByText('额度状态')).toBeTruthy()
    expect(within(overview).getByText('服务状态')).toBeTruthy()
    expect(within(overview).getByText('1/3 个网关启用')).toBeTruthy()
  })

  it('keeps the operations panel compact and non-wrapping at desktop widths', async () => {
    renderPage()

    const overview = await screen.findByRole('region', { name: '运行概览' })
    const operationsGrid = overview.querySelector('.grid')
    expect(operationsGrid?.className).toContain('@3xl:grid-cols-')
    expect(within(overview).getByText('HTTP 200 · 5ms').className).toContain('truncate')

    const probe = screen.getByText('HTTP 401 · 4ms')
    expect(probe.parentElement?.className).toContain('whitespace-nowrap')
  })

  it('renders missing quota as unavailable instead of a null percent', async () => {
    statusPayload = {
      ...payload,
      quota: { ...payload.quota, daily: null },
    }
    renderPage()

    expect(await screen.findByText('日额度剩余')).toBeTruthy()
    expect(screen.queryByText('null%')).toBeNull()
  })

  it('renders gateways as square cards linking to filtered channel management', async () => {
    renderPage()

    expect(await screen.findByText('网关总览')).toBeTruthy()
    const devinCard = screen.getByRole('link', { name: /devin/ })
    expect(devinCard.className).toContain('aspect-square')
    expect(devinCard.getAttribute('href')).toContain('/console/ops/channels')
    expect(devinCard.getAttribute('href')).toMatch(/filter=(?:53|%2253%22)/)

    expect(screen.getByText('天翼云')).toBeTruthy()
    expect(screen.getByText('share ds4.1')).toBeTruthy()
    expect(screen.getByText('手动禁用')).toBeTruthy()
    expect(screen.getAllByText('启用').length).toBeGreaterThan(0)
    expect(screen.getByText('自动禁用')).toBeTruthy()
    expect(screen.getByText('HTTP 401 · 4ms')).toBeTruthy()
    expect(screen.getByText('不可达')).toBeTruthy()
  })

  it('selects the current upstream and applies only a changed free model', async () => {
    renderPage()

    const select = (await screen.findByLabelText('上游模型')) as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('swe-2-1-high'))
    const apply = screen.getByRole('button', { name: '应用' }) as HTMLButtonElement
    expect(apply.disabled).toBe(true)

    fireEvent.change(select, { target: { value: 'swe-2-1-low' } })
    expect(apply.disabled).toBe(false)
    fireEvent.click(apply)

    await waitFor(() => expect(posted.some((body) => body.includes('swe-2-1-low'))).toBe(true))
    expect(await screen.findByText('已切换上游模型')).toBeTruthy()
  })
})
