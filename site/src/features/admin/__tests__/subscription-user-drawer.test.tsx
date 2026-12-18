import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { SubscriptionUserDrawer } from '../SubscriptionUserDrawer'
import type { AdminSubscriptionPlan } from '../subscriptions-api'

const page = copy.pages.adminSubscriptions.userDrawer

interface SubscriptionFixture {
  id: number
  user_id: number
  plan_id: number
  amount_total: number
  amount_used: number
  start_time: number
  end_time: number
  status: string
  source: string
}

function makeSubscription(overrides: Partial<SubscriptionFixture> = {}): SubscriptionFixture {
  return {
    id: 11,
    user_id: 10023,
    plan_id: 1,
    amount_total: 100_000_000,
    amount_used: 25_000_000,
    start_time: 1_700_000_000,
    end_time: 4_102_444_800,
    status: 'active',
    source: 'order',
    ...overrides,
  }
}

const plans: AdminSubscriptionPlan[] = [
  { id: 1, title: '月度包', price_amount: 9.9, enabled: true, total_amount: 100_000_000 },
  { id: 2, title: '年度包', price_amount: 99, enabled: true, total_amount: 500_000_000 },
  { id: 3, title: '停用包', price_amount: 1, enabled: false, total_amount: 0 },
]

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

let subscriptions: SubscriptionFixture[] = []
let recorded: RecordedRequest[] = []

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({ method, url, body })

  if (url === '/api/subscription/admin/users/10023/subscriptions' && method === 'GET') {
    return jsonResponse({
      success: true,
      data: subscriptions.map((subscription) => ({ subscription })),
    })
  }
  if (url === '/api/subscription/admin/users/10023/subscriptions' && method === 'POST') {
    return jsonResponse({
      success: true,
      data: {
        message_key: 'User group will be upgraded to {{group}}',
        message_params: { group: 'vip' },
      },
    })
  }
  if (
    url === '/api/subscription/admin/user_subscriptions/11/invalidate' &&
    method === 'POST'
  ) {
    subscriptions = subscriptions.map((subscription) =>
      subscription.id === 11 ? { ...subscription, status: 'cancelled' } : subscription,
    )
    return jsonResponse({
      success: true,
      data: {
        message_key: 'User group will be reverted to {{group}}',
        message_params: { group: 'default' },
      },
    })
  }
  if (url === '/api/subscription/admin/user_subscriptions/11' && method === 'DELETE') {
    subscriptions = subscriptions.filter((subscription) => subscription.id !== 11)
    return jsonResponse({ success: true, data: null })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  subscriptions = [makeSubscription()]
  recorded = []
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderDrawer() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SubscriptionUserDrawer open plans={plans} onClose={() => {}} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function lookupUser(userId = '10023') {
  fireEvent.change(screen.getByLabelText(page.userId), { target: { value: userId } })
  fireEvent.click(screen.getByRole('button', { name: page.lookup }))
}

describe('SubscriptionUserDrawer', () => {
  it('rejects an invalid user ID without querying the API', async () => {
    renderDrawer()

    lookupUser('abc')

    expect(await screen.findByText(copy.pages.adminSubscriptions.errors.invalidUser)).toBeTruthy()
    expect(
      recorded.filter((request) => request.url.includes('/subscription/admin/users/')),
    ).toHaveLength(0)
  })

  it('loads the user subscriptions and renders plan, status, quota and source', async () => {
    renderDrawer()
    lookupUser()

    const table = await screen.findByRole('table')
    expect(within(table).getByText('月度包')).toBeTruthy()
    expect(screen.getByText('生效中')).toBeTruthy()
    expect(screen.getByText('¥100.00')).toBeTruthy()
    expect(screen.getByText('¥25.00')).toBeTruthy()
    expect(screen.getByText('订单购买')).toBeTruthy()
    expect(screen.getByText('2100-01-01 08:00:00')).toBeTruthy()
  })

  it('offers only enabled plans for binding, posts the chosen plan and shows the group notice', async () => {
    renderDrawer()
    lookupUser()
    await screen.findByRole('table')

    const select = screen.getByLabelText(page.bindPlan) as HTMLSelectElement
    expect(within(select).queryByRole('option', { name: '停用包' })).toBeNull()
    expect(within(select).getByRole('option', { name: '年度包' })).toBeTruthy()

    fireEvent.change(select, { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: page.bind }))

    await waitFor(() =>
      expect(
        recorded.find(
          (request) =>
            request.method === 'POST' &&
            request.url === '/api/subscription/admin/users/10023/subscriptions',
        )?.body,
      ).toEqual({ plan_id: 2 }),
    )
    expect(await screen.findByText('用户分组已升级为 vip。')).toBeTruthy()
    expect(await screen.findByText(page.bindSuccess)).toBeTruthy()
  })

  it('shows the empty state when the user has no subscriptions', async () => {
    subscriptions = []
    renderDrawer()
    lookupUser()

    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.emptyReason)).toBeTruthy()
  })

  it('invalidates a subscription only after confirmation and shows the group notice', async () => {
    renderDrawer()
    lookupUser()

    fireEvent.click(
      await screen.findByRole('button', { name: page.invalidateLabel('月度包') }),
    )
    const confirmTitle = await screen.findByText(page.invalidateConfirmTitle)
    const confirmDialog = confirmTitle.closest('[role="dialog"]') as HTMLElement
    expect(
      recorded.filter((request) => request.url.includes('/invalidate')),
    ).toHaveLength(0)

    fireEvent.click(
      within(confirmDialog).getByRole('button', { name: page.confirmInvalidate }),
    )

    await waitFor(() =>
      expect(
        recorded.find((request) => request.url.endsWith('/user_subscriptions/11/invalidate')),
      ).toMatchObject({ method: 'POST' }),
    )
    expect(await screen.findByText('用户分组已恢复为 default。')).toBeTruthy()
    expect(await screen.findByText(page.invalidated)).toBeTruthy()
  })

  it('deletes a subscription only after confirmation', async () => {
    renderDrawer()
    lookupUser()

    fireEvent.click(await screen.findByRole('button', { name: page.deleteLabel('月度包') }))
    const confirmTitle = await screen.findByText(page.deleteConfirmTitle)
    const confirmDialog = confirmTitle.closest('[role="dialog"]') as HTMLElement
    expect(recorded.filter((request) => request.method === 'DELETE')).toHaveLength(0)

    fireEvent.click(within(confirmDialog).getByRole('button', { name: page.confirmDelete }))

    await waitFor(() =>
      expect(
        recorded.find((request) => request.method === 'DELETE' && request.url.endsWith('/user_subscriptions/11')),
      ).toBeTruthy(),
    )
    expect(await screen.findByText(page.deleted)).toBeTruthy()
    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
  })
})
