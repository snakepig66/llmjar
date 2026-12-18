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

import { SubscriptionsPage } from '../subscriptions'

interface PlanFixture {
  id: number
  title: string
  subtitle: string
  price_amount: number
  currency: string
  duration_unit: string
  duration_value: number
  custom_seconds: number
  enabled: boolean
  sort_order: number
  allow_balance_pay: boolean
  allow_wallet_overflow: boolean
  max_purchase_per_user: number
  total_amount: number
  quota_reset_period: string
  quota_reset_custom_seconds: number
  upgrade_group: string
  downgrade_group: string
  stripe_price_id: string
  creem_product_id: string
  waffo_pancake_product_id: string
  created_at: number
  updated_at: number
}

function makePlan(overrides: Partial<PlanFixture> = {}): PlanFixture {
  return {
    id: 1,
    title: '月度畅享包',
    subtitle: '每月 100 元额度',
    price_amount: 9.9,
    currency: 'USD',
    duration_unit: 'month',
    duration_value: 1,
    custom_seconds: 0,
    enabled: true,
    sort_order: 10,
    allow_balance_pay: true,
    allow_wallet_overflow: false,
    max_purchase_per_user: 2,
    total_amount: 100_000_000,
    quota_reset_period: 'monthly',
    quota_reset_custom_seconds: 0,
    upgrade_group: '',
    downgrade_group: '',
    stripe_price_id: '',
    creem_product_id: '',
    waffo_pancake_product_id: '',
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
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

let plans: PlanFixture[] = []
let recorded: RecordedRequest[] = []
let failLoad = false
let failToggle = false
let failSave: string | null = null
let nextId = 2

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

  if (url === '/api/subscription/admin/plans' && method === 'GET') {
    if (failLoad) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({
      success: true,
      data: plans.map((plan) => ({ plan })),
    })
  }
  if (url === '/api/subscription/admin/plans' && method === 'POST') {
    if (failSave) return jsonResponse({ success: false, message: failSave }, 400)
    const input = (body?.plan ?? {}) as Record<string, unknown>
    const created: PlanFixture = {
      ...makePlan(),
      ...(input as Partial<PlanFixture>),
      id: nextId++,
      created_at: 1_700_001_000,
      updated_at: 1_700_001_000,
    }
    plans = [created, ...plans]
    return jsonResponse({ success: true, data: { plan: created } })
  }
  if (
    url.startsWith('/api/subscription/admin/plans/') &&
    (method === 'PUT' || method === 'PATCH')
  ) {
    const id = Number(url.split('/').at(-1))
    if (method === 'PATCH') {
      if (failToggle) return jsonResponse({ success: false, message: 'toggle failed' }, 500)
      plans = plans.map((plan) =>
        plan.id === id ? { ...plan, enabled: Boolean(body?.enabled) } : plan,
      )
      return jsonResponse({ success: true, data: null })
    }
    const input = (body?.plan ?? {}) as Record<string, unknown>
    plans = plans.map((plan) =>
      plan.id === id ? { ...plan, ...(input as Partial<PlanFixture>), id } : plan,
    )
    return jsonResponse({ success: true, data: null })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  plans = []
  recorded = []
  failLoad = false
  failToggle = false
  failSave = null
  nextId = 2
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
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SubscriptionsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('ops subscriptions page', () => {
  it('renders a plan with price, quota, period, reset rule, payment rules and enabled state', async () => {
    plans = [makePlan()]
    renderPage()

    expect(await screen.findByText('月度畅享包')).toBeTruthy()
    expect(screen.getByText('每月 100 元额度')).toBeTruthy()
    expect(screen.getByText('¥9.90')).toBeTruthy()
    expect(screen.getByText('币种：USD')).toBeTruthy()
    expect(screen.getByText('¥100.00')).toBeTruthy()
    expect(screen.getByText('1 个月')).toBeTruthy()
    expect(screen.getByText('每月')).toBeTruthy()
    expect(screen.getByText('允许余额支付')).toBeTruthy()
    expect(screen.getByText('不兜底')).toBeTruthy()
    expect(screen.getByText('最多 2 次')).toBeTruthy()
    const toggle = screen.getByRole('switch', { name: '启用状态：月度畅享包' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('shows the empty state with a create shortcut when there are no plans', async () => {
    renderPage()

    expect(await screen.findByText(copy.pages.adminSubscriptions.emptyTitle)).toBeTruthy()
    expect(
      screen.getAllByRole('button', { name: copy.pages.adminSubscriptions.newPlan }).length,
    ).toBeGreaterThan(0)
  })

  it('shows a load error and recovers after retrying', async () => {
    failLoad = true
    plans = [makePlan()]
    renderPage()

    expect(await screen.findByText(copy.pages.adminCommon.loadError)).toBeTruthy()
    failLoad = false
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))

    expect(await screen.findByText('月度畅享包')).toBeTruthy()
  })

  it('toggles a plan with PATCH, refreshes the list and shows a success toast', async () => {
    plans = [makePlan()]
    renderPage()

    const toggle = await screen.findByRole('switch', { name: '启用状态：月度畅享包' })
    fireEvent.click(toggle)

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'PATCH')).toMatchObject({
        url: '/api/subscription/admin/plans/1',
        body: { enabled: false },
      }),
    )
    await waitFor(() => expect(screen.getByText(copy.pages.adminSubscriptions.toast.disabled)).toBeTruthy())
    await waitFor(() =>
      expect(
        screen
          .getByRole('switch', { name: '启用状态：月度畅享包' })
          .getAttribute('aria-checked'),
      ).toBe('false'),
    )
  })

  it('keeps the switch unchanged and shows a failure toast when toggling fails', async () => {
    failToggle = true
    plans = [makePlan()]
    renderPage()

    const toggle = await screen.findByRole('switch', { name: '启用状态：月度畅享包' })
    fireEvent.click(toggle)

    await waitFor(() => expect(screen.getByText(copy.pages.adminCommon.errors.generic)).toBeTruthy())
    expect(
      screen
        .getByRole('switch', { name: '启用状态：月度畅享包' })
        .getAttribute('aria-checked'),
    ).toBe('true')
  })

  it('validates the create form, then posts the new plan and refreshes the list', async () => {
    renderPage()
    await screen.findByText(copy.pages.adminSubscriptions.emptyTitle)

    fireEvent.click(
      screen.getAllByRole('button', { name: copy.pages.adminSubscriptions.newPlan })[0],
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(copy.pages.adminSubscriptions.form.createTitle)).toBeTruthy()

    fireEvent.click(
      within(dialog).getByRole('button', { name: copy.pages.adminSubscriptions.form.submit }),
    )
    expect(
      await within(dialog).findByText(copy.pages.adminSubscriptions.errors.titleRequired),
    ).toBeTruthy()
    expect(
      within(dialog).getByText(copy.pages.adminSubscriptions.errors.priceRequired),
    ).toBeTruthy()
    expect(recorded.filter((request) => request.method === 'POST')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText('套餐标题'), {
      target: { value: '新套餐' },
    })
    fireEvent.change(within(dialog).getByLabelText('价格（元）'), {
      target: { value: '19.9' },
    })
    fireEvent.change(within(dialog).getByLabelText('总额度（元）'), {
      target: { value: '50' },
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: copy.pages.adminSubscriptions.form.submit }),
    )

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'POST')?.url).toBe(
        '/api/subscription/admin/plans',
      ),
    )
    expect(recorded.find((request) => request.method === 'POST')?.body).toMatchObject({
      plan: {
        title: '新套餐',
        price_amount: 19.9,
        total_amount: 50_000_000,
        currency: 'USD',
        duration_unit: 'month',
        duration_value: 1,
        enabled: true,
        allow_balance_pay: true,
        allow_wallet_overflow: true,
        quota_reset_period: 'never',
      },
    })
    await waitFor(() =>
      expect(screen.getByText(copy.pages.adminSubscriptions.toast.created)).toBeTruthy(),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('新套餐')).toBeTruthy()
  })

  it('prefills the edit drawer, only enables save after a change, and PUTs the plan', async () => {
    plans = [makePlan()]
    renderPage()

    fireEvent.click(await screen.findByRole('button', { name: '编辑套餐：月度畅享包' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('编辑套餐：月度畅享包')).toBeTruthy()

    const titleInput = within(dialog).getByLabelText('套餐标题') as HTMLInputElement
    expect(titleInput.value).toBe('月度畅享包')
    expect((within(dialog).getByLabelText('价格（元）') as HTMLInputElement).value).toBe('9.9')
    expect((within(dialog).getByLabelText('总额度（元）') as HTMLInputElement).value).toBe('100')

    const saveButton = within(dialog).getByRole('button', {
      name: copy.pages.adminSubscriptions.form.submit,
    }) as HTMLButtonElement
    expect(saveButton.disabled).toBe(true)
    fireEvent.change(titleInput, { target: { value: '月度升级包' } })
    await waitFor(() => expect(saveButton.disabled).toBe(false))
    fireEvent.click(saveButton)

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'PUT')?.url).toBe(
        '/api/subscription/admin/plans/1',
      ),
    )
    expect(recorded.find((request) => request.method === 'PUT')?.body).toMatchObject({
      plan: {
        id: 1,
        title: '月度升级包',
        price_amount: 9.9,
        total_amount: 100_000_000,
        duration_unit: 'month',
        duration_value: 1,
        enabled: true,
        allow_balance_pay: true,
        allow_wallet_overflow: false,
        max_purchase_per_user: 2,
        quota_reset_period: 'monthly',
      },
    })
    await waitFor(() =>
      expect(screen.getByText(copy.pages.adminSubscriptions.toast.updated)).toBeTruthy(),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('月度升级包')).toBeTruthy()
  })

  it('keeps the drawer open and toasts a translated server error when saving fails', async () => {
    failSave = 'Upgrade group does not exist'
    renderPage()
    await screen.findByText(copy.pages.adminSubscriptions.emptyTitle)

    fireEvent.click(
      screen.getAllByRole('button', { name: copy.pages.adminSubscriptions.newPlan })[0],
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('套餐标题'), {
      target: { value: '失败套餐' },
    })
    fireEvent.change(within(dialog).getByLabelText('价格（元）'), {
      target: { value: '5' },
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: copy.pages.adminSubscriptions.form.submit }),
    )

    expect(
      await screen.findByText(copy.pages.adminSubscriptions.errors.upgradeGroupInvalid),
    ).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(
      screen.queryByText(copy.pages.adminSubscriptions.toast.created),
    ).toBeNull()
  })

  it('reveals and validates custom duration and reset inputs before submitting', async () => {
    renderPage()
    await screen.findByText(copy.pages.adminSubscriptions.emptyTitle)

    fireEvent.click(
      screen.getAllByRole('button', { name: copy.pages.adminSubscriptions.newPlan })[0],
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText('套餐标题'), {
      target: { value: '自定义包' },
    })
    fireEvent.change(within(dialog).getByLabelText('价格（元）'), {
      target: { value: '5' },
    })

    expect(within(dialog).queryByLabelText('自定义时长（秒）')).toBeNull()
    expect(within(dialog).queryByLabelText('自定义重置间隔（秒）')).toBeNull()

    fireEvent.change(within(dialog).getByLabelText('时长单位'), {
      target: { value: 'custom' },
    })
    fireEvent.change(within(dialog).getByLabelText('额度重置周期'), {
      target: { value: 'custom' },
    })
    expect(within(dialog).queryByLabelText('时长数值')).toBeNull()
    expect(await within(dialog).findByLabelText('自定义时长（秒）')).toBeTruthy()
    expect(within(dialog).getByLabelText('自定义重置间隔（秒）')).toBeTruthy()

    fireEvent.click(
      within(dialog).getByRole('button', { name: copy.pages.adminSubscriptions.form.submit }),
    )
    expect(
      await within(dialog).findByText(copy.pages.adminSubscriptions.errors.customSecondsInvalid),
    ).toBeTruthy()
    expect(
      within(dialog).getByText(
        copy.pages.adminSubscriptions.errors.resetCustomSecondsInvalid,
      ),
    ).toBeTruthy()
    expect(recorded.filter((request) => request.method === 'POST')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText('自定义时长（秒）'), {
      target: { value: '3600' },
    })
    fireEvent.change(within(dialog).getByLabelText('自定义重置间隔（秒）'), {
      target: { value: '600' },
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: copy.pages.adminSubscriptions.form.submit }),
    )

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'POST')?.body).toMatchObject({
        plan: {
          duration_unit: 'custom',
          duration_value: 0,
          custom_seconds: 3600,
          quota_reset_period: 'custom',
          quota_reset_custom_seconds: 600,
        },
      }),
    )
  })
})
