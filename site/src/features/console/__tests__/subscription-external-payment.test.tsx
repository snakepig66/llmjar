import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import { SubscriptionSection } from '../components/SubscriptionSection'
import type { SubscriptionPlanRecord, SubscriptionSelf } from '../subscription'
import { LAST_SUBSCRIPTION_STORAGE_KEY } from '../subscription-payment'
import { LAST_TOPUP_STORAGE_KEY } from '../topup'
import type { TopupInfo } from '../types'

const navigationMocks = vi.hoisted(() => ({ assign: vi.fn() }))

vi.mock('@/lib/navigation', () => ({
  assignWindowLocation: navigationMocks.assign,
}))

const MONTHLY_PLAN: SubscriptionPlanRecord = {
  plan: {
    id: 11,
    title: '月享套餐',
    price_amount: 29,
    duration_unit: 'month',
    duration_value: 1,
    allow_balance_pay: true,
    allow_wallet_overflow: true,
    max_purchase_per_user: 0,
    total_amount: 50_000_000,
    quota_reset_period: 'monthly',
    stripe_price_id: 'price_month',
  },
}

const ONLINE_PLAN: SubscriptionPlanRecord = {
  plan: {
    id: 12,
    title: '在线专享套餐',
    price_amount: 99,
    duration_unit: 'day',
    duration_value: 7,
    allow_balance_pay: false,
    allow_wallet_overflow: true,
    max_purchase_per_user: 0,
    total_amount: 10_000_000,
    quota_reset_period: 'never',
    creem_product_id: 'prod_online',
    waffo_pancake_product_id: 'waffo_prod_online',
  },
}

const SELF: SubscriptionSelf = {
  billing_preference: 'subscription_first',
  subscriptions: [
    {
      subscription: {
        id: 101,
        plan_id: 11,
        amount_total: 50_000_000,
        amount_used: 0,
        start_time: 2_500_000_000,
        end_time: 2_600_000_000,
        status: 'active',
        allow_wallet_overflow: true,
      },
    },
  ],
  all_subscriptions: [
    {
      subscription: {
        id: 101,
        plan_id: 11,
        amount_total: 50_000_000,
        amount_used: 0,
        start_time: 2_500_000_000,
        end_time: 2_600_000_000,
        status: 'active',
        allow_wallet_overflow: true,
      },
    },
  ],
}

const baseInfo: TopupInfo = {
  enable_online_topup: false,
  pay_methods: [],
  min_topup: 1,
  amount_options: [],
  discount: null,
  topup_link: '',
}

const fullInfo: TopupInfo = {
  ...baseInfo,
  enable_online_topup: true,
  enable_stripe_topup: true,
  enable_creem_topup: true,
  enable_waffo_topup: true,
  enable_waffo_pancake_topup: true,
  pay_methods: [
    { name: '支付宝', type: 'alipay' },
    { name: 'Stripe', type: 'stripe' },
    { name: '微信', type: 'wxpay' },
    { name: '支付宝直连', type: 'alipay_direct' },
    { name: 'Waffo (Global Payment)', type: 'waffo' },
    { name: 'Waffo Pancake', type: 'waffo_pancake' },
  ],
}

interface RecordedRequest {
  path: string
  method: string
  body: unknown
}

interface SubmittedForm {
  action: string
  fields: Record<string, string>
}

type Handler = (body: Record<string, unknown> | undefined) => unknown | Promise<unknown>

let plans: SubscriptionPlanRecord[]
let selfData: SubscriptionSelf
let topupInfo: TopupInfo
let topupInfoError: boolean
let handlers: Record<string, Handler>
let requests: RecordedRequest[] = []
let submittedForms: SubmittedForm[] = []

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function parseBody(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string') return undefined
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return undefined
  }
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).split('?')[0]
  const body = parseBody(init?.body)
  requests.push({ path, method: init?.method ?? 'GET', body })
  if (path === '/api/subscription/plans') {
    return jsonResponse({ success: true, data: plans })
  }
  if (path === '/api/subscription/self') {
    return jsonResponse({ success: true, data: selfData })
  }
  if (path === '/api/user/topup/info') {
    if (topupInfoError) {
      return jsonResponse({ success: false, message: '支付配置加载失败' }, 500)
    }
    return jsonResponse({ success: true, data: topupInfo })
  }
  const handler = handlers[path]
  if (!handler) {
    return jsonResponse({ success: false, message: 'not found' }, 404)
  }
  const value = await handler(body)
  return value instanceof Response ? value : jsonResponse(value)
})

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

beforeEach(() => {
  plans = [MONTHLY_PLAN, ONLINE_PLAN]
  selfData = SELF
  topupInfo = fullInfo
  topupInfoError = false
  handlers = {}
  requests = []
  submittedForms = []
  navigationMocks.assign.mockClear()
  sessionStorage.clear()
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (
    this: HTMLFormElement,
  ) {
    const fields: Record<string, string> = {}
    for (const input of Array.from(this.querySelectorAll('input'))) {
      fields[input.name] = input.value
    }
    submittedForms.push({ action: this.action, fields })
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sessionStorage.clear()
})

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SubscriptionSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function openDialog(buttonName: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: buttonName }))
  return screen.findByRole('dialog')
}

function pendingMarker(): Record<string, unknown> | null {
  const raw = sessionStorage.getItem(LAST_SUBSCRIPTION_STORAGE_KEY)
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null
}

describe('subscription payment options', () => {
  it('lists only the gateways enabled globally and configured for each plan', async () => {
    renderSection()

    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()
    // Monthly plan: epay + Stripe (no Creem/Waffo product id).
    expect(await screen.findByText('在线支付：支付宝 / 微信 / Stripe')).toBeTruthy()
    // Online plan: epay + Creem + Waffo Pancake (no Stripe price id).
    expect(screen.getByText('在线支付：支付宝 / 微信 / Creem / Waffo Pancake')).toBeTruthy()
    expect(screen.getByRole('button', { name: '购买套餐 月享套餐' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '购买套餐 在线专享套餐' })).toBeTruthy()

    const onlineDialog = await openDialog('购买套餐 在线专享套餐')
    expect(within(onlineDialog).getByText('购买套餐')).toBeTruthy()
    expect(
      within(onlineDialog).getByText(
        '选择支付方式：余额支付立即扣款并开通订阅，在线支付会跳转到支付页面。',
      ),
    ).toBeTruthy()
    expect(
      within(onlineDialog)
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['支付宝', '微信', 'Creem', 'Waffo Pancake'])
    expect(within(onlineDialog).queryByRole('radio', { name: '余额支付' })).toBeNull()
    expect(within(onlineDialog).queryByRole('radio', { name: 'Stripe' })).toBeNull()
    expect(
      within(onlineDialog).getByRole('radio', { name: '支付宝' }).getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      within(onlineDialog).getByText(
        '将前往 支付宝 完成支付；支付完成后会回到钱包页面并刷新订阅状态。',
      ),
    ).toBeTruthy()

    fireEvent.click(within(onlineDialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const monthlyDialog = await openDialog('购买套餐 月享套餐')
    expect(
      within(monthlyDialog)
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['余额支付', '支付宝', '微信', 'Stripe'])
    expect(
      within(monthlyDialog).getByRole('radio', { name: '余额支付' }).getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      within(monthlyDialog).getByText(
        '将从可用余额中扣除 ¥29.00；订阅到期后不退款。',
      ),
    ).toBeTruthy()
  })

  it('hides online methods when top-up info fails and disables external-only plans', async () => {
    topupInfoError = true
    renderSection()

    expect(await screen.findByRole('heading', { name: '月享套餐' })).toBeTruthy()
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '用余额购买 月享套餐' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    )
    expect(screen.getByText('该套餐不支持余额购买')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: '用余额购买 在线专享套餐' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(screen.queryByText(/在线支付：/)).toBeNull()

    const dialog = await openDialog('用余额购买 月享套餐')
    expect(within(dialog).getByText('用余额购买套餐')).toBeTruthy()
    expect(within(dialog).queryByRole('radiogroup')).toBeNull()
    expect(within(dialog).queryByText('支付方式')).toBeNull()
  })

  it('opens an external-only plan with its single gateway selected and no balance warning', async () => {
    topupInfo = {
      ...baseInfo,
      enable_stripe_topup: true,
      pay_methods: [{ name: 'Stripe', type: 'stripe' }],
    }
    plans = [
      {
        plan: {
          ...MONTHLY_PLAN.plan,
          id: 12,
          title: '在线专享套餐',
          allow_balance_pay: false,
          stripe_price_id: 'price_online',
        },
      },
    ]
    handlers = {
      '/api/subscription/stripe/pay': () => ({
        message: 'success',
        data: { pay_link: 'https://checkout.stripe.com/session/online' },
      }),
    }
    renderSection()

    expect(await screen.findByRole('heading', { name: '在线专享套餐' })).toBeTruthy()
    expect(screen.getByText('在线支付：Stripe')).toBeTruthy()
    const button = screen.getByRole('button', {
      name: '购买套餐 在线专享套餐',
    }) as HTMLButtonElement
    expect(button.disabled).toBe(false)

    const dialog = await openDialog('购买套餐 在线专享套餐')
    expect(within(dialog).getByText('支付方式：Stripe')).toBeTruthy()
    expect(within(dialog).queryByRole('radiogroup')).toBeNull()
    expect(within(dialog).queryByText(/将从可用余额中扣除/)).toBeNull()
    expect(
      within(dialog).getByText(
        '将前往 Stripe 完成支付；支付完成后会回到钱包页面并刷新订阅状态。',
      ),
    ).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '前往支付' }))

    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://checkout.stripe.com/session/online',
      ),
    )
    expect(requests.find((request) => request.path === '/api/subscription/stripe/pay')?.body).toEqual(
      { plan_id: 12 },
    )
    expect(pendingMarker()).toMatchObject({
      provider: 'stripe',
      plan_id: 12,
      baseline_ids: [101],
    })
  })
})

describe('external subscription payment flows', () => {
  it('submits the epay form with the selected payment method and remembers out_trade_no', async () => {
    topupInfo = {
      ...baseInfo,
      enable_online_topup: true,
      pay_methods: [
        { name: '支付宝', type: 'alipay' },
        { name: '微信', type: 'wxpay' },
      ],
    }
    plans = [MONTHLY_PLAN]
    handlers = {
      '/api/subscription/epay/pay': () => ({
        message: 'success',
        data: { pid: '1001', out_trade_no: 'SUBUSR7NO1', sign: 'sig' },
        url: 'https://pay.example/submit',
      }),
    }
    renderSection()

    const dialog = await openDialog('购买套餐 月享套餐')
    fireEvent.click(within(dialog).getByRole('radio', { name: '微信' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '前往支付' }))

    await waitFor(() => expect(submittedForms).toHaveLength(1))
    expect(submittedForms[0]).toEqual({
      action: 'https://pay.example/submit',
      fields: { pid: '1001', out_trade_no: 'SUBUSR7NO1', sign: 'sig' },
    })
    expect(requests.find((request) => request.path === '/api/subscription/epay/pay')?.body).toEqual(
      { plan_id: 11, payment_method: 'wxpay' },
    )
    expect(pendingMarker()).toMatchObject({
      provider: 'epay',
      trade_no: 'SUBUSR7NO1',
      plan_id: 11,
      baseline_ids: [101],
    })
    expect(sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)).toBeNull()
    expect(navigationMocks.assign).not.toHaveBeenCalled()
    expect(await screen.findByText('正在跳转到支付页面')).toBeTruthy()
  })

  it('creates a Stripe checkout, shows the pending state, and redirects to pay_link', async () => {
    topupInfo = {
      ...baseInfo,
      enable_stripe_topup: true,
      pay_methods: [{ name: 'Stripe', type: 'stripe' }],
    }
    plans = [MONTHLY_PLAN]
    const gate = deferred()
    handlers = {
      '/api/subscription/stripe/pay': async () => {
        await gate.promise
        return {
          message: 'success',
          data: { pay_link: 'https://checkout.stripe.com/session/1' },
        }
      },
    }
    renderSection()

    const dialog = await openDialog('购买套餐 月享套餐')
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Stripe' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '前往支付' }))

    const pendingButton = await within(dialog).findByRole('button', {
      name: '正在创建支付订单',
    })
    expect((pendingButton as HTMLButtonElement).disabled).toBe(true)
    expect(navigationMocks.assign).not.toHaveBeenCalled()

    gate.resolve()
    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://checkout.stripe.com/session/1',
      ),
    )
    expect(requests.find((request) => request.path === '/api/subscription/stripe/pay')?.body).toEqual(
      { plan_id: 11 },
    )
    expect(pendingMarker()).toMatchObject({
      provider: 'stripe',
      plan_id: 11,
      baseline_ids: [101],
    })
    expect(pendingMarker()?.trade_no).toBeUndefined()
    expect(sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)).toBeNull()
    expect(await screen.findByText('正在跳转到支付页面')).toBeTruthy()
  })

  it('creates a Creem checkout with plan_id only and remembers order_id', async () => {
    topupInfo = { ...baseInfo, enable_creem_topup: true }
    plans = [
      {
        plan: {
          ...MONTHLY_PLAN.plan,
          creem_product_id: 'prod_month',
        },
      },
    ]
    handlers = {
      '/api/subscription/creem/pay': () => ({
        message: 'success',
        data: {
          checkout_url: 'https://creem.example/checkout/1',
          order_id: 'sub_ref_creem_1',
        },
      }),
    }
    renderSection()

    const dialog = await openDialog('购买套餐 月享套餐')
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Creem' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '前往支付' }))

    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://creem.example/checkout/1',
      ),
    )
    expect(requests.find((request) => request.path === '/api/subscription/creem/pay')?.body).toEqual(
      { plan_id: 11 },
    )
    expect(pendingMarker()).toMatchObject({
      provider: 'creem',
      trade_no: 'sub_ref_creem_1',
      plan_id: 11,
      baseline_ids: [101],
    })
  })

  it('creates a Waffo Pancake checkout and remembers its order_id', async () => {
    topupInfo = {
      ...baseInfo,
      enable_waffo_pancake_topup: true,
      pay_methods: [{ name: 'Waffo Pancake', type: 'waffo_pancake' }],
    }
    plans = [
      {
        plan: {
          ...MONTHLY_PLAN.plan,
          waffo_pancake_product_id: 'waffo_prod_month',
        },
      },
    ]
    handlers = {
      '/api/subscription/waffo-pancake/pay': () => ({
        message: 'success',
        data: {
          checkout_url: 'https://pancake.example/s/1',
          order_id: 'WAFFO_PANCAKE_SUB-1',
          session_id: 'sess_1',
        },
      }),
    }
    renderSection()

    const dialog = await openDialog('购买套餐 月享套餐')
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Waffo Pancake' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '前往支付' }))

    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://pancake.example/s/1',
      ),
    )
    expect(
      requests.find((request) => request.path === '/api/subscription/waffo-pancake/pay')
        ?.body,
    ).toEqual({ plan_id: 11 })
    expect(pendingMarker()).toMatchObject({
      provider: 'waffo_pancake',
      trade_no: 'WAFFO_PANCAKE_SUB-1',
      plan_id: 11,
      baseline_ids: [101],
    })
  })

  it('shows a Chinese error and keeps the dialog open when the gateway request fails', async () => {
    topupInfo = {
      ...baseInfo,
      enable_stripe_topup: true,
      pay_methods: [{ name: 'Stripe', type: 'stripe' }],
    }
    plans = [MONTHLY_PLAN]
    handlers = {
      '/api/subscription/stripe/pay': () => ({
        success: false,
        message: 'Stripe is not configured or key is invalid',
        message_key: 'Stripe is not configured or key is invalid',
      }),
    }
    renderSection()

    const dialog = await openDialog('购买套餐 月享套餐')
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Stripe' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '前往支付' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(within(dialog).getByText('该支付方式尚未配置完整，请选择其他支付方式。')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    const retryButton = within(dialog).getByRole('button', {
      name: '前往支付',
    }) as HTMLButtonElement
    expect(retryButton.disabled).toBe(false)
    expect(pendingMarker()).toBeNull()
    expect(navigationMocks.assign).not.toHaveBeenCalled()
  })

  it('rejects an unsafe gateway redirect URL without navigating or storing a marker', async () => {
    topupInfo = {
      ...baseInfo,
      enable_stripe_topup: true,
      pay_methods: [{ name: 'Stripe', type: 'stripe' }],
    }
    plans = [MONTHLY_PLAN]
    handlers = {
      '/api/subscription/stripe/pay': () => ({
        message: 'success',
        data: { pay_link: 'javascript:alert(1)' },
      }),
    }
    renderSection()

    const dialog = await openDialog('购买套餐 月享套餐')
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Stripe' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '前往支付' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(within(dialog).getByText('支付跳转地址无效，请稍后重试。')).toBeTruthy()
    expect(navigationMocks.assign).not.toHaveBeenCalled()
    expect(pendingMarker()).toBeNull()
  })

  it('keeps balance purchase as the default even when online gateways are available', async () => {
    handlers = {
      '/api/subscription/balance/pay': () => ({ success: true, data: null }),
    }
    renderSection()

    const dialog = await openDialog('购买套餐 月享套餐')
    expect(
      within(dialog).getByRole('radio', { name: '余额支付' }).getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      within(dialog).getByText('将从可用余额中扣除 ¥29.00；订阅到期后不退款。'),
    ).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '确认购买' }))

    await waitFor(() =>
      expect(
        requests.some(
          (request) =>
            request.method === 'POST' && request.path === '/api/subscription/balance/pay',
        ),
      ).toBe(true),
    )
    expect(
      requests.find((request) => request.path === '/api/subscription/balance/pay')?.body,
    ).toEqual({ plan_id: 11 })
    expect(await screen.findByText('购买成功，订阅已生效')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(pendingMarker()).toBeNull()
  })
})
