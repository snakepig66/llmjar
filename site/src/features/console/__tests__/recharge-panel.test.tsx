import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { RechargePanel } from '../components/RechargePanel'
import type { TopupInfo } from '../types'

const navigationMocks = vi.hoisted(() => ({ assign: vi.fn() }))

vi.mock('@/lib/navigation', () => ({
  assignWindowLocation: navigationMocks.assign,
}))

const recharge = copy.pages.consoleWallet.recharge

interface RecordedRequest {
  path: string
  method: string
  body: unknown
}

type Handler = (body: Record<string, unknown> | undefined) => unknown

let topupInfo: TopupInfo
let handlers: Record<string, Handler>
let requests: RecordedRequest[] = []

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
  if (path === '/api/user/topup/info') {
    return jsonResponse({ success: true, data: topupInfo })
  }
  const handler = handlers[path]
  if (!handler) {
    return jsonResponse({ success: false, message: 'not found' }, 404)
  }
  const value = handler(body)
  return value instanceof Response ? value : jsonResponse(value)
})

const baseInfo: TopupInfo = {
  enable_online_topup: false,
  enable_redemption: true,
  pay_methods: [],
  min_topup: 1,
  amount_options: [],
  discount: null,
  topup_link: '',
}

const twoCreemProducts = JSON.stringify([
  {
    productId: 'prod_basic',
    name: '基础包',
    price: 9.9,
    currency: 'USD',
    quota: 10_000_000,
  },
  {
    productId: 'prod_plus',
    name: '进阶包',
    price: 19.9,
    currency: 'USD',
    quota: 25_000_000,
  },
])

const waffoMethods = [
  {
    name: 'Card',
    icon: '/pay-card.png',
    payMethodType: 'CREDITCARD,DEBITCARD',
    payMethodName: '',
  },
  { name: 'Apple Pay', icon: '/pay-apple.png', payMethodType: 'APPLEPAY', payMethodName: 'APPLEPAY' },
]

beforeEach(() => {
  requests = []
  handlers = {}
  topupInfo = { ...baseInfo }
  navigationMocks.assign.mockClear()
  sessionStorage.clear()
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RechargePanel />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function pathsRequested(): string[] {
  return requests.map((request) => request.path)
}

async function waitForPayEnabled(): Promise<HTMLButtonElement> {
  const button = await screen.findByRole('button', { name: '去支付' })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  return button as HTMLButtonElement
}

describe('payment method rendering', () => {
  it('renders every gateway from pay_methods and omits Creem until it is enabled', async () => {
    topupInfo = {
      ...baseInfo,
      enable_online_topup: true,
      enable_alipay_topup: true,
      enable_stripe_topup: true,
      enable_waffo_topup: true,
      enable_waffo_pancake_topup: true,
      pay_methods: [
        { name: '微信', type: 'wxpay', min_topup: '1' },
        { name: 'Stripe', type: 'stripe', min_topup: '1' },
        { name: '支付宝', type: 'alipay_direct', min_topup: '1' },
        { name: 'Waffo Pancake', type: 'waffo_pancake', min_topup: '1' },
        { name: 'Waffo (Global Payment)', type: 'waffo', min_topup: '1' },
      ],
      amount_options: [10],
    }
    renderPanel()

    for (const name of [
      '微信',
      'Stripe',
      '支付宝',
      'Waffo Pancake',
      'Waffo (Global Payment)',
    ]) {
      expect(
        await screen.findByRole('button', { name }),
      ).toBeTruthy()
    }
    expect(screen.queryByRole('button', { name: 'Creem' })).toBeNull()
    // alipay_direct stays the preferred default when it is configured.
    expect(
      screen.getByRole('button', { name: '支付宝' }).getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('renders the unconfigured notice with no pay action when no gateway is enabled', async () => {
    renderPanel()
    expect(await screen.findByText('在线充值未配置，请联系管理员')).toBeTruthy()
    expect(screen.getByText('未配置')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '去支付' })).toBeNull()
  })
})

describe('Stripe flow', () => {
  const stripeInfo: TopupInfo = {
    ...baseInfo,
    enable_stripe_topup: true,
    stripe_min_topup: 5,
    amount_options: [10],
    pay_methods: [{ name: 'Stripe', type: 'stripe', min_topup: '5' }],
  }

  it('quotes through stripe/amount, then submits stripe/pay and redirects to pay_link', async () => {
    topupInfo = stripeInfo
    handlers = {
      '/api/user/stripe/amount': () => ({ message: 'success', data: '10.00' }),
      '/api/user/stripe/pay': () => ({
        message: 'success',
        data: { pay_link: 'https://checkout.stripe.com/session/1' },
      }),
    }
    renderPanel()

    const payButton = await waitForPayEnabled()
    expect(pathsRequested()).toContain('/api/user/stripe/amount')
    expect(
      requests.find((request) => request.path === '/api/user/stripe/amount')?.body,
    ).toEqual({ amount: 10 })
    expect(screen.getByTestId('topup-payable').textContent).toContain('实付 ¥10.00')

    fireEvent.click(payButton)

    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://checkout.stripe.com/session/1',
      ),
    )
    expect(
      requests.find((request) => request.path === '/api/user/stripe/pay')?.body,
    ).toEqual({ amount: 10, payment_method: 'stripe' })
    // Stripe never returns the order reference to the browser.
    expect(sessionStorage.getItem('mp:last-topup')).toBeNull()
  })

  it('disables pay below the gateway minimum and above the Stripe cap without quoting', async () => {
    topupInfo = { ...stripeInfo, amount_options: [] }
    handlers = {
      '/api/user/stripe/amount': (body) => ({
        message: 'success',
        data: String(body?.amount ?? 0),
      }),
    }
    renderPanel()

    const payButton = await screen.findByRole('button', { name: '去支付' })
    const amountInput = screen.getByLabelText('充值金额')
    fireEvent.change(amountInput, { target: { value: '3' } })
    await waitFor(() => expect((payButton as HTMLButtonElement).disabled).toBe(true))
    expect(screen.getByText('单笔最低 5 元')).toBeTruthy()
    expect(pathsRequested()).not.toContain('/api/user/stripe/amount')

    fireEvent.change(amountInput, { target: { value: '10' } })
    await waitFor(() => expect((payButton as HTMLButtonElement).disabled).toBe(false))
    expect(
      requests.find((request) => request.path === '/api/user/stripe/amount')?.body,
    ).toEqual({ amount: 10 })

    fireEvent.change(amountInput, { target: { value: '10001' } })
    await waitFor(() => expect((payButton as HTMLButtonElement).disabled).toBe(true))
    expect(screen.getByTestId('topup-payable').textContent).toContain(
      '单笔充值不能超过 10000 元',
    )
    expect(
      requests.filter((request) => request.path === '/api/user/stripe/amount'),
    ).toHaveLength(1)
  })

  it('shows a localized error and re-enables pay when stripe/pay rejects', async () => {
    topupInfo = stripeInfo
    handlers = {
      '/api/user/stripe/amount': () => ({ message: 'success', data: '10.00' }),
      '/api/user/stripe/pay': () =>
        jsonResponse({
          success: false,
          message: 'Top-up amount cannot be less than 5',
          message_key: 'Top-up amount cannot be less than {{min}}',
          message_params: { min: 5 },
          data: 10,
        }),
    }
    renderPanel()

    fireEvent.click(await waitForPayEnabled())

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('单笔充值不能低于 5 元')
    expect(navigationMocks.assign).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '去支付' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    )
  })

  it('shows the gateway failure copy for a message:error pay response', async () => {
    topupInfo = stripeInfo
    handlers = {
      '/api/user/stripe/amount': () => ({ message: 'success', data: '10.00' }),
      '/api/user/stripe/pay': () => ({
        message: 'error',
        data: 'Failed to start payment',
        message_key: 'Failed to start payment',
      }),
    }
    renderPanel()

    fireEvent.click(await waitForPayEnabled())

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(recharge.errors.failed)
    expect(navigationMocks.assign).not.toHaveBeenCalled()
  })

  it('rejects a non-http redirect URL returned by the gateway', async () => {
    topupInfo = stripeInfo
    handlers = {
      '/api/user/stripe/amount': () => ({ message: 'success', data: '10.00' }),
      '/api/user/stripe/pay': () => ({
        message: 'success',
        data: { pay_link: 'javascript:alert(1)' },
      }),
    }
    renderPanel()

    fireEvent.click(await waitForPayEnabled())

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(recharge.errors.invalidRedirect)
    expect(navigationMocks.assign).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('mp:last-topup')).toBeNull()
  })
})

describe('Creem flow', () => {
  it('renders Creem without a pay_methods entry and submits the selected product_id', async () => {
    topupInfo = {
      ...baseInfo,
      enable_creem_topup: true,
      creem_products: twoCreemProducts,
      amount_options: [],
    }
    handlers = {
      '/api/user/creem/pay': () => ({
        message: 'success',
        data: {
          checkout_url: 'https://checkout.creem.io/abc',
          order_id: 'ref_creem_1',
        },
      }),
    }
    renderPanel()

    expect(await screen.findByText('基础包')).toBeTruthy()
    expect(screen.getByText('进阶包')).toBeTruthy()
    expect(screen.getByText('$9.90')).toBeTruthy()
    expect(screen.getByText('到账 ¥10.00')).toBeTruthy()
    expect(screen.getByText('到账 ¥25.00')).toBeTruthy()
    // Creem is product based: no amount input or quote call.
    expect(screen.queryByLabelText('充值金额')).toBeNull()

    const plusButton = screen.getByRole('button', { name: /进阶包/ })
    fireEvent.click(plusButton)
    expect(plusButton.getAttribute('aria-pressed')).toBe('true')

    const payButton = await waitForPayEnabled()
    fireEvent.click(payButton)

    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://checkout.creem.io/abc',
      ),
    )
    expect(
      requests.find((request) => request.path === '/api/user/creem/pay')?.body,
    ).toEqual({ product_id: 'prod_plus', payment_method: 'creem' })
    expect(pathsRequested()).not.toContain('/api/user/amount')
    expect(JSON.parse(sessionStorage.getItem('mp:last-topup') ?? '{}')).toMatchObject({
      trade_no: 'ref_creem_1',
      provider: 'creem',
    })
  })
})

describe('Waffo flows', () => {
  const waffoInfo: TopupInfo = {
    ...baseInfo,
    enable_waffo_topup: true,
    waffo_min_topup: 1,
    amount_options: [10],
    pay_methods: [{ name: 'Waffo (Global Payment)', type: 'waffo', min_topup: '1' }],
    waffo_pay_methods: waffoMethods,
  }

  it('quotes through waffo/amount and sends the chosen pay_method_index', async () => {
    topupInfo = waffoInfo
    handlers = {
      '/api/user/waffo/amount': () => ({ message: 'success', data: '10.00' }),
      '/api/user/waffo/pay': () => ({
        message: 'success',
        data: {
          payment_url: 'https://pay.waffo.example/order/1',
          order_id: 'WAFFO-1',
        },
      }),
    }
    renderPanel()

    await waitFor(() =>
      expect(pathsRequested()).toContain('/api/user/waffo/amount'),
    )
    expect(screen.getByRole('button', { name: '自动选择' }).getAttribute('aria-pressed')).toBe(
      'true',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Apple Pay' }))
    expect(
      screen.getByRole('button', { name: 'Apple Pay' }).getAttribute('aria-pressed'),
    ).toBe('true')

    fireEvent.click(await waitForPayEnabled())

    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://pay.waffo.example/order/1',
      ),
    )
    expect(
      requests.find((request) => request.path === '/api/user/waffo/pay')?.body,
    ).toEqual({ amount: 10, pay_method_index: 1 })
    expect(JSON.parse(sessionStorage.getItem('mp:last-topup') ?? '{}')).toMatchObject({
      trade_no: 'WAFFO-1',
      provider: 'waffo',
    })
  })

  it('omits pay_method_index when Waffo auto-selection is kept', async () => {
    topupInfo = waffoInfo
    handlers = {
      '/api/user/waffo/amount': () => ({ message: 'success', data: '10.00' }),
      '/api/user/waffo/pay': () => ({
        message: 'success',
        data: {
          payment_url: 'https://pay.waffo.example/order/2',
          order_id: 'WAFFO-2',
        },
      }),
    }
    renderPanel()

    fireEvent.click(await waitForPayEnabled())

    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://pay.waffo.example/order/2',
      ),
    )
    expect(
      requests.find((request) => request.path === '/api/user/waffo/pay')?.body,
    ).toEqual({ amount: 10 })
  })

  it('quotes through waffo-pancake/amount and submits the amount only', async () => {
    topupInfo = {
      ...baseInfo,
      enable_waffo_pancake_topup: true,
      waffo_pancake_min_topup: 2,
      amount_options: [10],
      pay_methods: [{ name: 'Waffo Pancake', type: 'waffo_pancake', min_topup: '2' }],
    }
    handlers = {
      '/api/user/waffo-pancake/amount': () => ({ message: 'success', data: '10.00' }),
      '/api/user/waffo-pancake/pay': () => ({
        message: 'success',
        data: {
          checkout_url: 'https://pay.pancake.example/s/1',
          order_id: 'WAFFO_PANCAKE-1',
          session_id: 'cs_1',
        },
      }),
    }
    renderPanel()

    await waitFor(() =>
      expect(pathsRequested()).toContain('/api/user/waffo-pancake/amount'),
    )
    expect(screen.getByText('Waffo Pancake')).toBeTruthy()
    fireEvent.click(await waitForPayEnabled())

    await waitFor(() =>
      expect(navigationMocks.assign).toHaveBeenCalledWith(
        'https://pay.pancake.example/s/1',
      ),
    )
    expect(
      requests.find((request) => request.path === '/api/user/waffo-pancake/pay')?.body,
    ).toEqual({ amount: 10 })
    expect(JSON.parse(sessionStorage.getItem('mp:last-topup') ?? '{}')).toMatchObject({
      trade_no: 'WAFFO_PANCAKE-1',
      provider: 'waffo_pancake',
    })
  })
})

describe('existing epay flow', () => {
  it('posts the hidden form to the gateway and remembers its trade_no', async () => {
    topupInfo = {
      ...baseInfo,
      enable_online_topup: true,
      amount_options: [10],
      pay_methods: [{ name: '微信', type: 'wxpay', min_topup: '1' }],
    }
    handlers = {
      '/api/user/amount': () => ({ message: 'success', data: '10' }),
      '/api/user/pay': () => ({
        message: 'success',
        data: { pid: '1001', sign: 'sig' },
        url: 'https://pay.example/submit',
        trade_no: 'EPAY-1',
      }),
    }
    const submitted: string[] = []
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (
      this: HTMLFormElement,
    ) {
      submitted.push(this.action)
    })
    renderPanel()

    expect(await screen.findByText('微信')).toBeTruthy()
    fireEvent.click(await waitForPayEnabled())

    await waitFor(() => expect(submitted).toEqual(['https://pay.example/submit']))
    expect(
      requests.find((request) => request.path === '/api/user/pay')?.body,
    ).toEqual({ amount: 10, payment_method: 'wxpay' })
    expect(JSON.parse(sessionStorage.getItem('mp:last-topup') ?? '{}')).toEqual({
      trade_no: 'EPAY-1',
      at: expect.any(Number),
    })
    expect(navigationMocks.assign).not.toHaveBeenCalled()
  })
})
