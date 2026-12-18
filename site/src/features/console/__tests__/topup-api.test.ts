import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'

import {
  quoteTopupAmount,
  requestAlipayTopup,
  requestCreemTopup,
  requestEpayTopup,
  requestStripeTopup,
  requestWaffoPancakeTopup,
  requestWaffoTopup,
} from '../api'
import { paymentErrorMessage } from '../topup'

interface RecordedRequest {
  path: string
  method: string
  body: unknown
}

let recorded: RecordedRequest[] = []
let nextResponse: () => Response = () => jsonResponse({})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const path = url.split('?')[0]
  const rawBody = init?.body
  recorded.push({
    path,
    method: init?.method ?? 'GET',
    body: typeof rawBody === 'string' ? (JSON.parse(rawBody) as unknown) : undefined,
  })
  return nextResponse()
})

beforeEach(() => {
  recorded = []
  nextResponse = () => jsonResponse({})
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('top-up quote routing', () => {
  it.each([
    ['', '/api/user/amount'],
    ['alipay_direct', '/api/user/amount'],
    ['alipay', '/api/user/amount'],
    ['stripe', '/api/user/stripe/amount'],
    ['waffo', '/api/user/waffo/amount'],
    ['waffo_pancake', '/api/user/waffo-pancake/amount'],
  ])('quotes %s through its own amount endpoint', async (method, endpoint) => {
    nextResponse = () => jsonResponse({ message: 'success', data: '12.50' })

    const amount = await quoteTopupAmount(10, method)

    expect(amount).toBe(12.5)
    expect(recorded).toEqual([{ path: endpoint, method: 'POST', body: { amount: 10 } }])
  })

  it('keeps the payment_error payload on a quote failure so it can be localized', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'error',
        data: 'Top-up amount cannot be less than 5',
        message_key: 'Top-up amount cannot be less than {{min}}',
        message_params: { min: 5 },
      })

    let caught: unknown
    try {
      await quoteTopupAmount(3, 'stripe')
    } catch (error) {
      caught = error
    }

    expect(paymentErrorMessage(caught, 'fallback')).toBe(
      copy.pages.consoleWallet.recharge.errors.tooLow('5'),
    )
  })

  it('rejects a non-numeric quote with the quote copy', async () => {
    nextResponse = () => jsonResponse({ message: 'success', data: 'not-a-price' })
    await expect(quoteTopupAmount(10)).rejects.toThrow(
      copy.pages.consoleWallet.recharge.quoteFailed,
    )
  })
})

describe('gateway pay requests', () => {
  it('submits Stripe amount and payment_method and reads pay_link', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'success',
        data: { pay_link: 'https://checkout.stripe.com/session/1' },
      })

    const payment = await requestStripeTopup(10)

    expect(payment).toEqual({ pay_link: 'https://checkout.stripe.com/session/1' })
    expect(recorded).toEqual([
      {
        path: '/api/user/stripe/pay',
        method: 'POST',
        body: { amount: 10, payment_method: 'stripe' },
      },
    ])
  })

  it('submits the Creem product id and reads checkout_url + order_id', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'success',
        data: {
          checkout_url: 'https://checkout.creem.io/abc',
          order_id: 'ref_creem_1',
        },
      })

    const payment = await requestCreemTopup('prod_plus')

    expect(payment).toEqual({
      checkout_url: 'https://checkout.creem.io/abc',
      order_id: 'ref_creem_1',
    })
    expect(recorded).toEqual([
      {
        path: '/api/user/creem/pay',
        method: 'POST',
        body: { product_id: 'prod_plus', payment_method: 'creem' },
      },
    ])
  })

  it('omits pay_method_index for Waffo auto-selection and includes it when chosen', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'success',
        data: { payment_url: 'https://pay.waffo.example/1', order_id: 'WAFFO-1' },
      })

    await requestWaffoTopup(10)
    await requestWaffoTopup(10, 1)

    expect(recorded).toEqual([
      { path: '/api/user/waffo/pay', method: 'POST', body: { amount: 10 } },
      {
        path: '/api/user/waffo/pay',
        method: 'POST',
        body: { amount: 10, pay_method_index: 1 },
      },
    ])
  })

  it('submits Waffo Pancake amount only and reads checkout_url + order_id', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'success',
        data: {
          checkout_url: 'https://pay.pancake.example/s/1',
          order_id: 'WAFFO_PANCAKE-1',
          session_id: 'cs_1',
        },
      })

    const payment = await requestWaffoPancakeTopup(10)

    expect(payment).toMatchObject({
      checkout_url: 'https://pay.pancake.example/s/1',
      order_id: 'WAFFO_PANCAKE-1',
      session_id: 'cs_1',
    })
    expect(recorded).toEqual([
      { path: '/api/user/waffo-pancake/pay', method: 'POST', body: { amount: 10 } },
    ])
  })

  it('localizes the envelope error Stripe returns for an out-of-range amount', async () => {
    nextResponse = () =>
      jsonResponse({
        success: false,
        message: 'Top-up amount cannot exceed 10000',
        message_key: 'Top-up amount cannot exceed {{max}}',
        message_params: { max: 10000 },
        data: 10,
      })

    let caught: unknown
    try {
      await requestStripeTopup(20000)
    } catch (error) {
      caught = error
    }

    expect(paymentErrorMessage(caught, 'fallback')).toBe(
      copy.pages.consoleWallet.recharge.errors.tooHigh('10000'),
    )
  })

  it('rejects a Stripe failure delivered as HTTP 200 message:error', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'error',
        data: 'Failed to start payment',
        message_key: 'Failed to start payment',
      })

    let caught: unknown
    try {
      await requestStripeTopup(10)
    } catch (error) {
      caught = error
    }

    expect(paymentErrorMessage(caught, 'fallback')).toBe(
      copy.pages.consoleWallet.recharge.errors.failed,
    )
  })
})

describe('existing epay and Alipay wrappers', () => {
  it('keeps the raw epay payload (url, data, trade_no) on success', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'success',
        data: { pid: '1001', sign: 'sig' },
        url: 'https://pay.example/submit',
        trade_no: 'EPAY-1',
      })

    const payment = await requestEpayTopup(10, 'wxpay')

    expect(payment).toMatchObject({
      message: 'success',
      url: 'https://pay.example/submit',
      trade_no: 'EPAY-1',
      data: { pid: '1001', sign: 'sig' },
    })
    expect(recorded).toEqual([
      { path: '/api/user/pay', method: 'POST', body: { amount: 10, payment_method: 'wxpay' } },
    ])
  })

  it('rejects an epay payment_error payload instead of treating it as success', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'error',
        data: 'Payment method does not exist',
        message_key: 'Payment method does not exist',
      })

    await expect(requestEpayTopup(10, 'wxpay')).rejects.toThrow(
      'Payment method does not exist',
    )
  })

  it('keeps the raw Alipay payload and forwards the client type', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'success',
        data: {
          trade_no: 'ALIPAY-1',
          pay_url: 'https://openapi.alipay.com/gateway.do?order=1',
          total_amount: '10.00',
        },
      })

    const payment = await requestAlipayTopup(10, 'wap')

    expect(payment.data).toMatchObject({
      trade_no: 'ALIPAY-1',
      pay_url: 'https://openapi.alipay.com/gateway.do?order=1',
    })
    expect(recorded).toEqual([
      {
        path: '/api/user/alipay/pay',
        method: 'POST',
        body: { amount: 10, payment_method: 'alipay_direct', client: 'wap' },
      },
    ])
  })

  it('localizes an unavailable Alipay gateway error', async () => {
    nextResponse = () =>
      jsonResponse({
        message: 'error',
        data: 'Payment information has not been configured by administrator',
        message_key: 'Payment information has not been configured by administrator',
      })

    let caught: unknown
    try {
      await requestAlipayTopup(10, 'pc')
    } catch (error) {
      caught = error
    }

    expect(paymentErrorMessage(caught, 'fallback')).toBe(
      copy.pages.consoleWallet.recharge.errors.gatewayUnavailable,
    )
  })
})
