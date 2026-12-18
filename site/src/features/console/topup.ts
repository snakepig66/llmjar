/**
 * Multi-gateway top-up helpers shared by the wallet recharge panel.
 *
 * The backend describes every usable gateway through GET /user/topup/info:
 *  - epay / alipay_direct / stripe / waffo / waffo_pancake come from pay_methods
 *    (the backend appends the direct gateways itself);
 *  - creem is the exception: it is advertised through enable_creem_topup and
 *    creem_products instead of a pay_methods entry, so the panel adds it;
 *  - Waffo channels are configured in waffo_pay_methods and selected by their
 *    array index (pay_method_index), never by client-invented type/name.
 */

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import type {
  CreemProduct,
  TopupInfo,
  TopupPayMethod,
  WaffoPayMethod,
} from './types'

const page = copy.pages.consoleWallet.recharge

export const CREEM_METHOD_TYPE = 'creem'
/** Stripe checkout rejects quantities above 10 000 (topup_stripe.go). */
export const STRIPE_MAX_TOPUP = 10_000

export const LAST_TOPUP_STORAGE_KEY = 'mp:last-topup'

/** Parse creem_products, which the backend sends as a JSON string. */
export function parseCreemProducts(raw: unknown): CreemProduct[] {
  let list: unknown = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return []
    try {
      list = JSON.parse(text) as unknown
    } catch {
      return []
    }
  }
  if (!Array.isArray(list)) return []

  const products: CreemProduct[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const productId =
      typeof record.productId === 'string' ? record.productId.trim() : ''
    const name = typeof record.name === 'string' ? record.name.trim() : ''
    if (!productId || !name) continue
    const price = Number(record.price)
    const quota = Number(record.quota)
    const currency =
      typeof record.currency === 'string' && record.currency.trim()
        ? record.currency.trim().toUpperCase()
        : 'USD'
    products.push({
      productId,
      name,
      price: Number.isFinite(price) ? price : 0,
      currency,
      quota: Number.isFinite(quota) ? quota : 0,
    })
  }
  return products
}

/** Parse waffo_pay_methods (normally an array; a JSON string is tolerated). */
export function parseWaffoPayMethods(raw: unknown): WaffoPayMethod[] {
  let list: unknown = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return []
    try {
      list = JSON.parse(text) as unknown
    } catch {
      return []
    }
  }
  if (!Array.isArray(list)) return []

  const methods: WaffoPayMethod[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    methods.push({
      name: typeof record.name === 'string' ? record.name : '',
      icon: typeof record.icon === 'string' ? record.icon : undefined,
      payMethodType:
        typeof record.payMethodType === 'string' ? record.payMethodType : '',
      payMethodName:
        typeof record.payMethodName === 'string' ? record.payMethodName : '',
    })
  }
  return methods
}

/** Normalize pay_methods.min_topup (the backend sends string values). */
export function payMethodMinTopup(method: TopupPayMethod | undefined): number {
  const value = Number(method?.min_topup ?? 0)
  return Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * pay_methods entries normally carry min_topup, but fall back to the gateway's
 * top-level *_min_topup field when an entry omits it (or sends zero).
 */
function resolveMethodMinTopup(method: TopupPayMethod, info: TopupInfo): string {
  if (payMethodMinTopup(method) > 0) return String(method.min_topup)
  let fallback: number | undefined
  if (method.type === 'stripe') fallback = info.stripe_min_topup
  else if (method.type === 'alipay_direct') fallback = info.alipay_min_topup
  else if (method.type === 'waffo') fallback = info.waffo_min_topup
  else if (method.type === 'waffo_pancake') fallback = info.waffo_pancake_min_topup
  if (fallback !== undefined && Number.isFinite(Number(fallback))) return String(fallback)
  return String(method.min_topup ?? '')
}

/**
 * Build the gateway list from topup/info.
 *
 * pay_methods is authoritative and keeps its order. Direct gateways that the
 * backend advertises through its enable_* flags are added only when missing so
 * a minimal payload still renders; Creem has no pay_methods entry at all and
 * is always derived from enable_creem_topup + creem_products.
 */
export function buildTopupMethods(info: TopupInfo | undefined): TopupPayMethod[] {
  if (!info) return []
  const methods: TopupPayMethod[] = []
  const seen = new Set<string>()
  const push = (method: TopupPayMethod) => {
    if (!method.type || seen.has(method.type)) return
    seen.add(method.type)
    methods.push({
      ...method,
      min_topup: resolveMethodMinTopup(method, info),
    })
  }

  for (const method of info.pay_methods ?? []) {
    if (!method || typeof method !== 'object' || typeof method.type !== 'string') {
      continue
    }
    push(method)
  }

  if (info.enable_stripe_topup) {
    push({
      name: page.methods.stripe,
      type: 'stripe',
      min_topup: String(info.stripe_min_topup ?? 0),
    })
  }
  if (info.enable_alipay_topup) {
    push({
      name: page.methods.alipay,
      type: 'alipay_direct',
      min_topup: String(info.alipay_min_topup ?? 0),
    })
  }
  if (info.enable_waffo_pancake_topup) {
    push({
      name: page.methods.waffoPancake,
      type: 'waffo_pancake',
      min_topup: String(info.waffo_pancake_min_topup ?? 0),
    })
  }
  if (info.enable_waffo_topup) {
    push({
      name: page.methods.waffo,
      type: 'waffo',
      min_topup: String(info.waffo_min_topup ?? 0),
    })
  }
  if (info.enable_creem_topup && parseCreemProducts(info.creem_products).length > 0) {
    push({ name: page.methods.creem, type: CREEM_METHOD_TYPE })
  }

  return methods
}

/** Effective minimum for the selected gateway: global min and gateway min. */
export function minTopupForMethod(
  info: TopupInfo | undefined,
  method: TopupPayMethod | undefined,
): number {
  const globalMin = Number(info?.min_topup ?? 0)
  const safeGlobal = Number.isFinite(globalMin) && globalMin > 0 ? globalMin : 0
  return Math.max(safeGlobal, payMethodMinTopup(method))
}

/** Client-side max for gateways that enforce one before the quote call. */
export function maxTopupForMethod(methodType: string): number | null {
  return methodType === 'stripe' ? STRIPE_MAX_TOPUP : null
}

/** Creem prices are denominated in the product's own currency. */
export function formatCreemPrice(price: number, currency: string): string {
  if (!Number.isFinite(price)) return '—'
  const amount = price.toFixed(2)
  const code = currency.trim().toUpperCase()
  if (code === 'USD') return `$${amount}`
  if (code === 'EUR') return `€${amount}`
  if (code === 'CNY') return `¥${amount}`
  return `${amount} ${code}`.trim()
}

/**
 * Only http(s) hosted payment pages may be opened from a payment response.
 * Reject javascript:, data: and relative values defensively.
 */
export function isSafeRedirectUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed) return false
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Validate a gateway redirect URL before leaving the page; returns the wallet
 * copy to show when it cannot be opened, or null when it is safe to navigate.
 */
export function redirectErrorMessage(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return page.errors.failed
  if (!isSafeRedirectUrl(rawUrl)) return page.errors.invalidRedirect
  return null
}

export interface LastTopup {
  trade_no: string
  provider?: string
  at: number
}

/**
 * Remember the trade number returned by a gateway so the wallet can poll the
 * order after the browser returns. Stripe returns no trade number, so callers
 * pass undefined there.
 */
export function rememberLastTopup(
  tradeNo: string | null | undefined,
  provider?: string,
): void {
  if (!tradeNo) return
  try {
    // Keep the legacy epay entry shape ({ trade_no, at }) unchanged.
    const value: LastTopup = provider
      ? { trade_no: tradeNo, provider, at: Date.now() }
      : { trade_no: tradeNo, at: Date.now() }
    sessionStorage.setItem(LAST_TOPUP_STORAGE_KEY, JSON.stringify(value))
  } catch {
    // Storage can be unavailable (private mode); the callback still settles.
  }
}

export function readLastTopup(): LastTopup | null {
  try {
    const raw = sessionStorage.getItem(LAST_TOPUP_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<LastTopup> | null
    if (!parsed || typeof parsed.trade_no !== 'string' || !parsed.trade_no) {
      return null
    }
    return {
      trade_no: parsed.trade_no,
      provider:
        typeof parsed.provider === 'string' && parsed.provider
          ? parsed.provider
          : undefined,
      at: typeof parsed.at === 'number' ? parsed.at : 0,
    }
  } catch {
    // A corrupt entry is equivalent to a missing one.
    return null
  }
}

export function clearLastTopup(): void {
  try {
    sessionStorage.removeItem(LAST_TOPUP_STORAGE_KEY)
  } catch {
    // Storage can be unavailable (private mode); nothing to clear.
  }
}

/** Navigate the whole tab to the gateway with its hidden form fields. */
export function submitPaymentForm(url: string, params: Record<string, string>): void {
  const form = document.createElement('form')
  form.action = url
  form.method = 'POST'
  form.style.display = 'none'
  for (const [key, value] of Object.entries(params)) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = key
    input.value = String(value)
    form.appendChild(input)
  }
  document.body.appendChild(form)
  form.submit()
  form.remove()
}

/**
 * Localize the payment-gateway business errors. These endpoints return English
 * common.NewMessage keys (message_key + message_params) rather than stable
 * codes, so known messages are mapped to the wallet copy and the raw details
 * fallback is only used when the API helper already localized them.
 */
export function paymentErrorMessage(
  error: unknown,
  fallback: string,
  knownMin?: number,
): string {
  if (!(error instanceof ApiError)) return fallback
  const details =
    error.details && typeof error.details === 'object'
      ? (error.details as Record<string, unknown>)
      : {}
  const params =
    details.message_params && typeof details.message_params === 'object'
      ? (details.message_params as Record<string, unknown>)
      : {}
  const candidates = [
    details.message_key,
    error.message,
    details.message,
    details.data,
  ].filter((value): value is string => typeof value === 'string' && value.length > 0)
  const matches = (pattern: RegExp) => candidates.some((value) => pattern.test(value))

  if (matches(/cannot be less than/i)) {
    const min = params.min ?? knownMin
    return min !== undefined ? page.errors.tooLow(String(min)) : fallback
  }
  if (matches(/cannot exceed/i)) {
    const max = params.max
    return max !== undefined ? page.errors.tooHigh(String(max)) : fallback
  }
  if (matches(/payment amount is too low/i)) return page.errors.amountTooLow
  if (matches(/unsupported payment/i)) return page.errors.unsupportedMethod
  if (matches(/please select a product|product does not exist/i)) {
    return page.errors.productRequired
  }
  if (matches(/product configuration error|invalid product/i)) {
    return page.errors.productConfig
  }
  if (
    matches(
      /waffo payment is not enabled|waffo pancake configuration is incomplete|payment information has not been configured|not fully configured/i,
    )
  ) {
    return page.errors.gatewayUnavailable
  }
  if (matches(/invalid parameters/i)) return page.errors.invalidParameters
  if (matches(/failed to start payment|failed to create order|read query error/i)) {
    return page.errors.failed
  }
  if (matches(/redirect url is not in the trusted domain list/i)) {
    return page.errors.redirectNotTrusted
  }
  // A stable code is already localized by lib/api.ts; errors created by the
  // panel or the transport layer carry no backend payload and a localized
  // message already (redirect validation, network failure, auth refresh, ...).
  if (error.code || !error.details) return error.message || fallback
  return fallback
}
