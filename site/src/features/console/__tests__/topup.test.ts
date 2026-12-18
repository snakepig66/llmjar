import { beforeEach, describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import {
  buildTopupMethods,
  clearLastTopup,
  CREEM_METHOD_TYPE,
  formatCreemPrice,
  isSafeRedirectUrl,
  LAST_TOPUP_STORAGE_KEY,
  maxTopupForMethod,
  minTopupForMethod,
  parseCreemProducts,
  parseWaffoPayMethods,
  paymentErrorMessage,
  readLastTopup,
  redirectErrorMessage,
  rememberLastTopup,
} from '../topup'
import type { TopupInfo } from '../types'

const recharge = copy.pages.consoleWallet.recharge

const baseInfo: TopupInfo = {
  enable_online_topup: false,
  enable_redemption: true,
  pay_methods: [],
  min_topup: 1,
  amount_options: [],
  discount: null,
  topup_link: '',
}

const twoProducts = JSON.stringify([
  {
    productId: 'prod_basic',
    name: '基础包',
    price: 9.9,
    currency: 'usd',
    quota: 10_000_000,
  },
  {
    productId: 'prod_plus',
    name: '进阶包',
    price: 19.9,
    currency: 'EUR',
    quota: 25_000_000,
  },
])

describe('topup gateway list from /user/topup/info', () => {
  it('keeps pay_methods order and appends Creem parsed from the JSON string', () => {
    const methods = buildTopupMethods({
      ...baseInfo,
      pay_methods: [
        { name: '支付宝', type: 'alipay', min_topup: '1' },
        { name: 'Stripe', type: 'stripe', min_topup: '5' },
      ],
      enable_creem_topup: true,
      creem_products: twoProducts,
    })

    expect(methods.map((item) => item.type)).toEqual(['alipay', 'stripe', CREEM_METHOD_TYPE])
    expect(methods[1]).toMatchObject({ name: 'Stripe', min_topup: '5' })
    expect(methods[2]).toMatchObject({ name: recharge.methods.creem })
  })

  it('synthesizes direct gateways from enable flags only when pay_methods omits them', () => {
    const methods = buildTopupMethods({
      ...baseInfo,
      pay_methods: [{ name: 'Waffo (Global Payment)', type: 'waffo', min_topup: '2' }],
      enable_stripe_topup: true,
      stripe_min_topup: 5,
      enable_alipay_topup: true,
      alipay_min_topup: 1,
      enable_waffo_topup: true,
      waffo_min_topup: 2,
      enable_waffo_pancake_topup: true,
      waffo_pancake_min_topup: 3,
      enable_creem_topup: true,
      creem_products: twoProducts,
    })

    expect(methods.map((item) => item.type)).toEqual([
      'waffo',
      'stripe',
      'alipay_direct',
      'waffo_pancake',
      CREEM_METHOD_TYPE,
    ])
    expect(methods.find((item) => item.type === 'stripe')?.min_topup).toBe('5')
    expect(methods.find((item) => item.type === 'alipay_direct')?.min_topup).toBe('1')
    expect(methods.find((item) => item.type === 'waffo_pancake')?.min_topup).toBe('3')
  })

  it('does not advertise Creem when its product list is empty or malformed', () => {
    expect(
      buildTopupMethods({
        ...baseInfo,
        enable_creem_topup: true,
        creem_products: '[]',
      }),
    ).toEqual([])
    expect(
      buildTopupMethods({
        ...baseInfo,
        enable_creem_topup: true,
        creem_products: 'not json',
      }),
    ).toEqual([])
  })

  it('tolerates a null pay_methods list and a missing info payload', () => {
    expect(buildTopupMethods(undefined)).toEqual([])
    expect(
      buildTopupMethods({ ...baseInfo, pay_methods: null, enable_alipay_topup: true }),
    ).toEqual([{ name: recharge.methods.alipay, type: 'alipay_direct', min_topup: '0' }])
  })

  it('backfills a gateway minimum from *_min_topup when pay_methods omits it', () => {
    const methods = buildTopupMethods({
      ...baseInfo,
      stripe_min_topup: 5,
      enable_waffo_pancake_topup: true,
      waffo_pancake_min_topup: 2,
      pay_methods: [
        { name: 'Stripe', type: 'stripe' },
        { name: 'Waffo Pancake', type: 'waffo_pancake', min_topup: '0' },
      ],
    })
    expect(methods.find((item) => item.type === 'stripe')?.min_topup).toBe('5')
    expect(methods.find((item) => item.type === 'waffo_pancake')?.min_topup).toBe('2')
  })
})

describe('Creem product parsing and display', () => {
  it('parses products from the backend JSON string and normalizes currency', () => {
    const products = parseCreemProducts(twoProducts)
    expect(products).toEqual([
      { productId: 'prod_basic', name: '基础包', price: 9.9, currency: 'USD', quota: 10_000_000 },
      { productId: 'prod_plus', name: '进阶包', price: 19.9, currency: 'EUR', quota: 25_000_000 },
    ])
  })

  it('also accepts an already parsed array and drops incomplete entries', () => {
    const products = parseCreemProducts([
      { productId: 'p1', name: 'A', price: 1, quota: 2 },
      { productId: '', name: 'B', price: 1, quota: 2 },
      { productId: 'p3', name: 'C', price: 1, quota: 2 },
      null,
    ])
    expect(products.map((item) => item.productId)).toEqual(['p1', 'p3'])
    expect(products[0].currency).toBe('USD')
  })

  it('formats prices in the product currency', () => {
    expect(formatCreemPrice(9.9, 'USD')).toBe('$9.90')
    expect(formatCreemPrice(12, 'EUR')).toBe('€12.00')
    expect(formatCreemPrice(8, 'CNY')).toBe('¥8.00')
    expect(formatCreemPrice(500, 'JPY')).toBe('500.00 JPY')
    expect(formatCreemPrice(Number.NaN, 'USD')).toBe('—')
  })
})

describe('Waffo channel parsing', () => {
  it('keeps the backend array order that pay_method_index refers to', () => {
    const methods = parseWaffoPayMethods([
      { name: 'Card', payMethodType: 'CREDITCARD,DEBITCARD', payMethodName: '' },
      { name: 'Apple Pay', payMethodType: 'APPLEPAY', payMethodName: 'APPLEPAY' },
    ])
    expect(methods.map((item) => item.name)).toEqual(['Card', 'Apple Pay'])
    expect(methods[0].payMethodType).toBe('CREDITCARD,DEBITCARD')
  })

  it('tolerates a JSON string and null, and ignores malformed entries', () => {
    expect(
      parseWaffoPayMethods(
        JSON.stringify([{ name: 'Card', payMethodType: 'CREDITCARD' }, null]),
      ),
    ).toEqual([
      { name: 'Card', icon: undefined, payMethodType: 'CREDITCARD', payMethodName: '' },
    ])
    expect(parseWaffoPayMethods(null)).toEqual([])
    expect(parseWaffoPayMethods('{bad')).toEqual([])
  })
})

describe('topup limits', () => {
  it('uses the larger of the global and gateway minimum', () => {
    const method = { name: 'Stripe', type: 'stripe', min_topup: '5' }
    expect(minTopupForMethod(baseInfo, method)).toBe(5)
    expect(minTopupForMethod({ ...baseInfo, min_topup: 10 }, method)).toBe(10)
    expect(minTopupForMethod(baseInfo, undefined)).toBe(1)
    expect(minTopupForMethod({ ...baseInfo, min_topup: 0 }, method)).toBe(5)
  })

  it('enforces the Stripe 10 000 cap only for Stripe', () => {
    expect(maxTopupForMethod('stripe')).toBe(10_000)
    expect(maxTopupForMethod('waffo')).toBeNull()
    expect(maxTopupForMethod('waffo_pancake')).toBeNull()
    expect(maxTopupForMethod('alipay_direct')).toBeNull()
  })
})

describe('redirect validation', () => {
  it('accepts only absolute http(s) gateway URLs', () => {
    expect(isSafeRedirectUrl('https://checkout.stripe.com/session/1')).toBe(true)
    expect(isSafeRedirectUrl('http://pay.example/cashier')).toBe(true)
    expect(isSafeRedirectUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeRedirectUrl('data:text/html,hi')).toBe(false)
    expect(isSafeRedirectUrl('/relative/path')).toBe(false)
    expect(isSafeRedirectUrl('')).toBe(false)
    expect(isSafeRedirectUrl(undefined)).toBe(false)
  })

  it('returns the matching error copy for missing and unsafe URLs', () => {
    expect(redirectErrorMessage('https://pay.example/1')).toBeNull()
    expect(redirectErrorMessage('')).toBe(recharge.errors.failed)
    expect(redirectErrorMessage(undefined)).toBe(recharge.errors.failed)
    expect(redirectErrorMessage('javascript:alert(1)')).toBe(
      recharge.errors.invalidRedirect,
    )
  })
})

describe('last top-up memory', () => {
  beforeEach(() => {
    sessionStorage.clear()
  })

  it('round-trips the trade number and provider, then clears them', () => {
    rememberLastTopup('WAFFO-1', 'waffo')
    const stored = readLastTopup()
    expect(stored).toMatchObject({ trade_no: 'WAFFO-1', provider: 'waffo' })
    expect(stored?.at).toBeGreaterThan(0)

    clearLastTopup()
    expect(sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)).toBeNull()
    expect(readLastTopup()).toBeNull()
  })

  it('stores nothing when the gateway returned no trade number (Stripe)', () => {
    rememberLastTopup(undefined, 'stripe')
    expect(sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)).toBeNull()
  })

  it('treats a corrupt or incomplete stored entry as missing', () => {
    sessionStorage.setItem(LAST_TOPUP_STORAGE_KEY, '{broken')
    expect(readLastTopup()).toBeNull()
    sessionStorage.setItem(LAST_TOPUP_STORAGE_KEY, JSON.stringify({ provider: 'waffo' }))
    expect(readLastTopup()).toBeNull()
  })
})

describe('payment error localization', () => {
  it.each([
    [
      'cannot be less than',
      {
        message_key: 'Top-up amount cannot be less than {{min}}',
        message_params: { min: 5 },
        data: 'Top-up amount cannot be less than 5',
      },
      recharge.errors.tooLow('5'),
    ],
    [
      'cannot exceed',
      {
        message_key: 'Top-up amount cannot exceed {{max}}',
        message_params: { max: 10000 },
        data: 'Top-up amount cannot exceed 10000',
      },
      recharge.errors.tooHigh('10000'),
    ],
    [
      'payment amount too low',
      { message_key: 'Payment amount is too low', data: 'Payment amount is too low' },
      recharge.errors.amountTooLow,
    ],
    [
      'unsupported channel',
      { message_key: 'Unsupported payment channel', data: 'Unsupported payment channel' },
      recharge.errors.unsupportedMethod,
    ],
    [
      'product missing',
      { message_key: 'Please select a product', data: 'Please select a product' },
      recharge.errors.productRequired,
    ],
    [
      'product config',
      { message_key: 'Product configuration error', data: 'Product configuration error' },
      recharge.errors.productConfig,
    ],
    [
      'gateway disabled',
      { message_key: 'Waffo payment is not enabled', data: 'Waffo payment is not enabled' },
      recharge.errors.gatewayUnavailable,
    ],
    [
      'invalid parameters',
      { message_key: 'Invalid parameters', data: 'Invalid parameters' },
      recharge.errors.invalidParameters,
    ],
    [
      'start payment failed',
      { message_key: 'Failed to start payment', data: 'Failed to start payment' },
      recharge.errors.failed,
    ],
  ])('maps the %s backend message to the wallet copy', (_label, details, expected) => {
    const error = new ApiError(200, undefined, String(details.data), details)
    expect(paymentErrorMessage(error, 'fallback')).toBe(expected)
  })

  it('uses the known minimum when the backend does not echo params', () => {
    const error = new ApiError(200, undefined, 'Top-up amount cannot be less than 7', {
      message_key: 'Top-up amount cannot be less than {{min}}',
      data: 'Top-up amount cannot be less than 7',
    })
    expect(paymentErrorMessage(error, 'fallback', 7)).toBe(recharge.errors.tooLow('7'))
  })

  it('falls back for an unmapped backend message and keeps localized local errors', () => {
    expect(
      paymentErrorMessage(
        new ApiError(200, undefined, 'Something odd happened', {
          message_key: 'Something odd happened',
          data: 'Something odd happened',
        }),
        'fallback',
      ),
    ).toBe('fallback')
    expect(paymentErrorMessage(new Error('nope'), 'fallback')).toBe('fallback')
    expect(
      paymentErrorMessage(
        new ApiError(0, 'NETWORK_ERROR'),
        'fallback',
      ),
    ).toBe(copy.errors.NETWORK_ERROR)
    expect(
      paymentErrorMessage(
        new ApiError(200, undefined, recharge.errors.invalidRedirect),
        'fallback',
      ),
    ).toBe(recharge.errors.invalidRedirect)
  })
})
