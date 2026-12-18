/**
 * Buyer console data access.
 *
 * All endpoints are same-origin and go through lib/api.ts:
 *  - upstream keys:   /token, /token/:id, /token/:id/key, /user/topup
 *  - marketplace:     /marketplace/key/*, /marketplace/records/usage*,
 *                     /marketplace/wallet*
 *
 * The upstream key list is the source of truth for key identity; marketplace
 * preferences hang off the same token id.
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { ApiError, api } from '@/lib/api'
import { getSession } from '@/lib/session'

import type {
  AlipayPayment,
  AlipayTradeStatus,
  ConsoleKey,
  CreemPayment,
  CreateKeyInput,
  CreateKeyResult,
  EpayPayment,
  KeyDetail,
  KeyModel,
  KeyPref,
  KeyPrefInput,
  KeyTokenLimits,
  KeyTokenLimitsInput,
  PageInfo,
  StripePayment,
  SubscriptionCreemPayment,
  SubscriptionStripePayment,
  SubscriptionWaffoPancakePayment,
  TokenRecord,
  TopupInfo,
  TopUpRecord,
  UsageRecord,
  UsageRecordDetail,
  UsageStats,
  UsageSummary,
  WaffoPancakePayment,
  WaffoPayment,
  WalletLedgerEntry,
  WalletSummary,
  WalletTransaction,
  WalletTransactionKind,
} from './types'

import type { RecordFilterParams, SummaryFilterParams } from '@/features/records/filters'
import { buildRecordQuery } from '@/features/records/filters'

export type LedgerPage = PageInfo<WalletLedgerEntry>
export type WalletTransactionPage = PageInfo<WalletTransaction>
export type UsagePage = PageInfo<UsageRecord>
export type TokenPage = PageInfo<TokenRecord>
export type TopUpPage = PageInfo<TopUpRecord>

/**
 * Cost-breakdown fields added to GET /marketplace/records/usage (additive JSON
 * fields, so older payloads without them still type-check at the edges).
 */
export interface UsageCostFields {
  channel_type?: string
  multiplier_milli: number
  platform_fee_micro: number | string
  seller_credit_micro: number | string
}

export type UsageCostRecord = UsageRecord & UsageCostFields
export type UsageCostRecordDetail = UsageRecordDetail & UsageCostFields
export type UsageCostPage = PageInfo<UsageCostRecord>

/** Wallet flow filters: the buyer's consumption/refund plus seller income. */
export type WalletFlowKind = WalletTransactionKind | 'earning' | 'withdrawal' | 'all'
export type WalletFlowRowKind = Exclude<WalletFlowKind, 'all'>
export type WalletFlowRow = Omit<WalletTransaction, 'kind'> & { kind: WalletFlowRowKind }
export type WalletFlowPage = PageInfo<WalletFlowRow>

async function listTokens(): Promise<TokenPage> {
  return api.get<TokenPage>('/token/', { query: { p: 1, page_size: 100 } })
}

async function fetchKeyPref(tokenId: number): Promise<KeyPref | null> {
  try {
    return await api.get<KeyPref>('/marketplace/key/pref', {
      query: { token_id: tokenId },
    })
  } catch (error) {
    // A token that never saved preferences is a normal 404, not a failure.
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

async function fetchKeyModels(tokenId: number): Promise<KeyModel[]> {
  const payload = await api.get<{ models: KeyModel[] }>('/marketplace/key/models', {
    query: { token_id: tokenId },
  })
  return payload.models ?? []
}

/** Keys merged with their marketplace preference (models + strategy). */
export const consoleKeysQuery = () =>
  queryOptions({
    queryKey: ['console', 'keys'],
    queryFn: async (): Promise<ConsoleKey[]> => {
      const page = await listTokens()
      const prefs = await Promise.all(page.items.map((token) => fetchKeyPref(token.id)))
      return page.items.map((token, index) => ({ token, pref: prefs[index] }))
    },
    staleTime: 15_000,
  })

export const keyDetailQuery = (tokenId: number) =>
  queryOptions({
    queryKey: ['console', 'key', tokenId],
    queryFn: async (): Promise<KeyDetail> => {
      const [token, pref, models] = await Promise.all([
        api.get<TokenRecord>(`/token/${tokenId}`),
        fetchKeyPref(tokenId),
        fetchKeyModels(tokenId),
      ])
      return { token, pref, models }
    },
    staleTime: 10_000,
  })

export const usageStatsQuery = (days = 7) =>
  queryOptions({
    queryKey: ['console', 'usage-stats', days],
    queryFn: () => api.get<UsageStats>('/marketplace/records/usage/stats', { query: { days } }),
    staleTime: 60_000,
  })

export const usageRecordsQuery = (
  page: number,
  pageSize = 20,
  filters: Omit<RecordFilterParams, 'page' | 'page_size'> = {},
) =>
  queryOptions({
    queryKey: ['console', 'usage-records', page, pageSize, filters],
    queryFn: () =>
      api.get<UsagePage>('/marketplace/records/usage', {
        query: buildRecordQuery({ page, page_size: pageSize, ...filters }),
      }),
    staleTime: 20_000,
  })

export const usageRecordQuery = (requestId: string) =>
  queryOptions({
    queryKey: ['console', 'usage-record', requestId],
    queryFn: () =>
      api.get<UsageRecordDetail>(
        `/marketplace/records/usage/${encodeURIComponent(requestId)}`,
      ),
    staleTime: 60_000,
  })

/** GET /marketplace/records/usage/summary — buyer totals under the same filters. */
export const usageSummaryQuery = (filters: SummaryFilterParams = {}) =>
  queryOptions({
    queryKey: ['console', 'usage-summary', filters],
    queryFn: () =>
      api.get<UsageSummary>('/marketplace/records/usage/summary', {
        query: buildRecordQuery(filters),
      }),
    staleTime: 20_000,
  })

/** Usage list including the cost-breakdown fields (费用明细). */
export const usageRecordsCostQuery = (page: number, pageSize = 20) =>
  queryOptions({
    queryKey: ['console', 'usage-records', page, pageSize, 'cost'],
    queryFn: () =>
      api.get<UsageCostPage>('/marketplace/records/usage', {
        query: { page, page_size: pageSize },
      }),
    staleTime: 20_000,
  })

/** One usage record with channel type, fees and the retry chain. */
export const usageRecordCostQuery = (requestId: string) =>
  queryOptions({
    queryKey: ['console', 'usage-record', requestId, 'cost'],
    queryFn: () =>
      api.get<UsageCostRecordDetail>(
        `/marketplace/records/usage/${encodeURIComponent(requestId)}`,
      ),
    staleTime: 60_000,
  })

export const walletQuery = () =>
  queryOptions({
    queryKey: ['console', 'wallet'],
    queryFn: () => api.get<WalletSummary>('/marketplace/wallet'),
    staleTime: 30_000,
  })

/**
 * GET /user/ip — the caller's source IP as resolved by the trusted-proxy
 * configuration. The key forms offer it for one-click whitelisting; callers
 * hide the hint when the request fails.
 */
export const currentIPQuery = () =>
  queryOptions({
    queryKey: ['console', 'ip'],
    queryFn: () => api.get<{ ip: string }>('/user/ip'),
    staleTime: 5 * 60_000,
    retry: false,
  })

export const walletLedgerQuery = (page: number, pageSize = 20) =>
  queryOptions({
    queryKey: ['console', 'wallet-ledger', page, pageSize],
    queryFn: () =>
      api.get<LedgerPage>('/marketplace/wallet/ledger', {
        query: { page, page_size: pageSize },
      }),
    staleTime: 20_000,
  })

/**
 * Unified wallet stream: marketplace ledger rows and top-up orders merged,
 * newest first. kind=all|usage|topup selects both sources or one of them.
 */
export const walletTransactionsQuery = (
  page: number,
  kind: WalletTransactionKind | 'all' = 'all',
  pageSize = 20,
) =>
  queryOptions({
    queryKey: ['console', 'wallet-transactions', page, pageSize, kind],
    queryFn: () =>
      api.get<WalletTransactionPage>('/marketplace/wallet/transactions', {
        query: { p: page, page_size: pageSize, kind },
      }),
    staleTime: 20_000,
  })

/**
 * Extended wallet stream used by the console: every kind the backend accepts
 * (usage / refund / topup / earning / withdrawal / all). Kept beside the
 * original query so existing imports keep working.
 */
export const walletFlowQuery = (
  page: number,
  kind: WalletFlowKind = 'all',
  pageSize = 20,
) =>
  queryOptions({
    queryKey: ['console', 'wallet-transactions', page, pageSize, kind],
    queryFn: () =>
      api.get<WalletFlowPage>('/marketplace/wallet/transactions', {
        query: { p: page, page_size: pageSize, kind },
      }),
    staleTime: 20_000,
  })

/** Download URL for the ownership-scoped CSV export of one filter. */
export function walletTransactionsExportUrl(kind: WalletFlowKind = 'all'): string {
  return `/api/marketplace/wallet/transactions/export?kind=${encodeURIComponent(kind)}`
}

/**
 * Fetch the CSV export with the dashboard bearer token. A plain navigation to
 * the URL would only carry cookies, and this console authenticates with the
 * Authorization header, so the download goes through fetch and returns a Blob
 * the caller turns into an object URL.
 */
export async function fetchWalletTransactionsCsv(
  kind: WalletFlowKind = 'all',
): Promise<Blob> {
  const headers = new Headers()
  const token = getSession()?.accessToken
  if (token) headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(walletTransactionsExportUrl(kind), {
    method: 'GET',
    headers,
    credentials: 'include',
  })
  if (!response.ok) {
    let code: string | undefined
    let message: string | undefined
    try {
      const payload = (await response.json()) as {
        code?: string
        message?: string
        error?: { code?: string; message?: string }
      }
      code = payload?.code ?? payload?.error?.code
      message = payload?.message ?? payload?.error?.message
    } catch {
      // A non-JSON error body carries no extra detail.
    }
    throw new ApiError(response.status, code, message)
  }
  return response.blob()
}

/**
 * Create a key in one request: the backend writes the token, its routing
 * preference and the selected models in a single transaction and returns the
 * full key once. There is no "partial create" step in the client anymore.
 */
export async function createKey(input: CreateKeyInput): Promise<CreateKeyResult> {
  return api.post<CreateKeyResult>('/marketplace/key', input)
}

export async function saveKeyPref(input: KeyPrefInput): Promise<KeyPref> {
  return api.put<KeyPref>('/marketplace/key/pref', input)
}

/** PUT /marketplace/key/token — expiry and IP whitelist on the token row. */
export async function saveKeyTokenLimits(
  input: KeyTokenLimitsInput,
): Promise<KeyTokenLimits> {
  return api.put<KeyTokenLimits>('/marketplace/key/token', input)
}

export async function addKeyModel(
  tokenId: number,
  model: string,
  priceCapMilli: number,
): Promise<KeyModel[]> {
  const payload = await api.post<{ models: KeyModel[] }>('/marketplace/key/models', {
    token_id: tokenId,
    model,
    price_cap_milli: priceCapMilli,
  })
  return payload.models ?? []
}

export async function removeKeyModel(tokenId: number, model: string): Promise<void> {
  await api.delete<{ deleted: boolean }>('/marketplace/key/models', {
    body: { token_id: tokenId, model },
  })
}

export async function deleteKey(tokenId: number): Promise<void> {
  await api.delete<{ success: boolean }>(`/token/${tokenId}`)
}

/**
 * POST /token/batch — deletes the caller's selected tokens and returns the
 * number of rows actually removed. The request only carries numeric ids.
 */
export async function deleteKeysBatch(ids: number[]): Promise<number> {
  const count = await api.post<number>('/token/batch', { ids })
  return typeof count === 'number' ? count : 0
}

/**
 * POST /token/batch/keys — reveals the full keys for the caller's selected
 * tokens (backend caps the batch at 100 and audits the access). The returned
 * map is keyed by token id; callers must keep it in memory only and never log,
 * persist or put it in a URL.
 */
export async function revealTokenKeysBatch(ids: number[]): Promise<Record<number, string>> {
  const payload = await api.post<{ keys?: Record<string, string> }>('/token/batch/keys', {
    ids,
  })
  const keys: Record<number, string> = {}
  for (const [id, key] of Object.entries(payload?.keys ?? {})) {
    if (typeof key === 'string' && key) keys[Number(id)] = key
  }
  return keys
}

/**
 * PUT /token/ — writes the whole token row back through new-api's own update
 * endpoint. Callers pass the complete `TokenRecord` so name, expiry, quota,
 * group and every other field are preserved; only the edited fields differ.
 */
export async function updateToken(token: TokenRecord): Promise<void> {
  await api.put<{ success: boolean }>('/token/', token)
}

export async function setTokenStatus(tokenId: number, status: number): Promise<void> {
  await api.put<{ success: boolean }>('/token/?status_only=1', {
    id: tokenId,
    status,
  })
}

/** POST /token/:id/key — returns the one-time full key for the copy button. */
export async function revealTokenKey(tokenId: number): Promise<string> {
  const payload = await api.post<{ key: string }>(`/token/${tokenId}/key`)
  return payload.key
}

/** POST /user/topup — redeem a code; resolves to the credited quota (微元). */
export async function redeemCode(code: string): Promise<number> {
  const quota = await api.post<number>('/user/topup', { key: code })
  return typeof quota === 'number' ? quota : 0
}

export const topupInfoQuery = () =>
  queryOptions({
    queryKey: ['console', 'topup-info'],
    queryFn: () => api.get<TopupInfo>('/user/topup/info'),
    staleTime: 5 * 60_000,
  })

/** Payment endpoints answer { message, data } without the boolean envelope. */
interface PaymentEnvelope<T> {
  success?: boolean
  message?: string
  data?: T
  message_key?: string
  message_params?: Record<string, unknown>
}

function isPaymentErrorPayload(payload: unknown): payload is Record<string, unknown> {
  if (!payload || typeof payload !== 'object') return false
  const record = payload as Record<string, unknown>
  return record.success === false || record.message === 'error'
}

function paymentPayloadError(
  payload: Record<string, unknown>,
  fallbackMessage: string,
): ApiError {
  const errorData = payload.data
  const apiMessage = payload.message
  const detail =
    typeof errorData === 'string' && errorData.trim()
      ? errorData
      : typeof apiMessage === 'string' && apiMessage.trim()
        ? apiMessage
        : fallbackMessage
  // Keep the payload as details so callers can localize message_key/key params.
  return new ApiError(200, undefined, detail, payload)
}

/**
 * Send one payment request and unwrap its non-envelope success payload.
 * Errors arrive either as { success:false, ... } (thrown by lib/api) or as
 * HTTP 200 { message:"error", data:"..." }; both keep their raw payload in
 * ApiError.details.
 */
async function requestPaymentJson<T>(
  path: string,
  body: unknown,
  fallbackMessage: string,
): Promise<T> {
  const payload = await api.post<unknown>(path, body)
  if (isPaymentErrorPayload(payload)) {
    throw paymentPayloadError(payload, fallbackMessage)
  }
  if (payload && typeof payload === 'object') {
    const envelope = payload as PaymentEnvelope<T>
    if ('data' in envelope && (envelope.message === 'success' || envelope.success === true)) {
      return envelope.data as T
    }
  }
  return payload as T
}

function quoteEndpoint(paymentMethod: string): string {
  if (paymentMethod === 'stripe') return '/user/stripe/amount'
  if (paymentMethod === 'waffo') return '/user/waffo/amount'
  if (paymentMethod === 'waffo_pancake') return '/user/waffo-pancake/amount'
  return '/user/amount'
}

/**
 * POST /user/amount (epay/alipay), /user/stripe/amount, /user/waffo/amount or
 * /user/waffo-pancake/amount — the authoritative cash amount for one top-up
 * method. The UI must show this instead of multiplying locally: group ratios
 * and discounts are server-owned.
 */
export async function quoteTopupAmount(
  amount: number,
  paymentMethod = '',
): Promise<number> {
  const raw = await requestPaymentJson<unknown>(
    quoteEndpoint(paymentMethod),
    { amount },
    copy.pages.consoleWallet.recharge.quoteFailed,
  )
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new ApiError(200, undefined, copy.pages.consoleWallet.recharge.quoteFailed)
  }
  return value
}

/**
 * POST /user/pay — the epay response is not an envelope: it carries the
 * gateway URL plus hidden form fields the browser must POST to it.
 */
export async function requestEpayTopup(
  amount: number,
  paymentMethod: string,
): Promise<EpayPayment> {
  const payload = await api.post<EpayPayment | Record<string, unknown>>('/user/pay', {
    amount,
    payment_method: paymentMethod,
  })
  if (isPaymentErrorPayload(payload)) {
    throw paymentPayloadError(payload, copy.pages.consoleWallet.recharge.errors.failed)
  }
  return payload as EpayPayment
}

/** POST /user/alipay/pay — create a direct Alipay cashier redirect. */
export async function requestAlipayTopup(
  amount: number,
  client: 'pc' | 'wap',
): Promise<AlipayPayment> {
  const payload = await api.post<AlipayPayment | Record<string, unknown>>('/user/alipay/pay', {
    amount,
    payment_method: 'alipay_direct',
    client,
  })
  if (isPaymentErrorPayload(payload)) {
    throw paymentPayloadError(payload, copy.pages.consoleWallet.recharge.errors.failed)
  }
  return payload as AlipayPayment
}

/**
 * POST /user/stripe/pay — create a Stripe Checkout session. The response
 * carries only pay_link; Stripe's reference id is never sent back to the
 * browser, so there is no trade_no to remember for the return poll.
 */
export async function requestStripeTopup(amount: number): Promise<StripePayment> {
  return requestPaymentJson<StripePayment>(
    '/user/stripe/pay',
    { amount, payment_method: 'stripe' },
    copy.pages.consoleWallet.recharge.errors.failed,
  )
}

/** POST /user/creem/pay — product based checkout; returns checkout_url + order_id. */
export async function requestCreemTopup(productId: string): Promise<CreemPayment> {
  return requestPaymentJson<CreemPayment>(
    '/user/creem/pay',
    { product_id: productId, payment_method: 'creem' },
    copy.pages.consoleWallet.recharge.errors.failed,
  )
}

/**
 * POST /user/waffo/pay — amount plus an optional server-side pay method index.
 * Omitting pay_method_index lets Waffo choose the channel itself.
 */
export async function requestWaffoTopup(
  amount: number,
  payMethodIndex: number | null = null,
): Promise<WaffoPayment> {
  const body: { amount: number; pay_method_index?: number } = { amount }
  if (
    payMethodIndex !== null &&
    Number.isInteger(payMethodIndex) &&
    payMethodIndex >= 0
  ) {
    body.pay_method_index = payMethodIndex
  }
  return requestPaymentJson<WaffoPayment>(
    '/user/waffo/pay',
    body,
    copy.pages.consoleWallet.recharge.errors.failed,
  )
}

/** POST /user/waffo-pancake/pay — amount only; returns checkout_url + order_id. */
export async function requestWaffoPancakeTopup(
  amount: number,
): Promise<WaffoPancakePayment> {
  return requestPaymentJson<WaffoPancakePayment>(
    '/user/waffo-pancake/pay',
    { amount },
    copy.pages.consoleWallet.recharge.errors.failed,
  )
}

/**
 * POST /subscription/epay/pay — epay subscription purchase. Like /user/pay the
 * answer is not an envelope: it carries the gateway URL plus the hidden form
 * fields, and the form's out_trade_no is the subscription order number.
 */
export async function requestSubscriptionEpayPay(
  planId: number,
  paymentMethod: string,
): Promise<EpayPayment> {
  const payload = await api.post<EpayPayment | Record<string, unknown>>(
    '/subscription/epay/pay',
    { plan_id: planId, payment_method: paymentMethod },
  )
  if (isPaymentErrorPayload(payload)) {
    throw paymentPayloadError(
      payload,
      copy.pages.consoleWallet.subscription.errors.gatewayFailed,
    )
  }
  return payload as EpayPayment
}

/** POST /subscription/stripe/pay — Stripe Checkout pay link for one plan. */
export async function requestSubscriptionStripePay(
  planId: number,
): Promise<SubscriptionStripePayment> {
  return requestPaymentJson<SubscriptionStripePayment>(
    '/subscription/stripe/pay',
    { plan_id: planId },
    copy.pages.consoleWallet.subscription.errors.gatewayFailed,
  )
}

/** POST /subscription/creem/pay — Creem checkout URL + order reference. */
export async function requestSubscriptionCreemPay(
  planId: number,
): Promise<SubscriptionCreemPayment> {
  return requestPaymentJson<SubscriptionCreemPayment>(
    '/subscription/creem/pay',
    { plan_id: planId },
    copy.pages.consoleWallet.subscription.errors.gatewayFailed,
  )
}

/** POST /subscription/waffo-pancake/pay — Pancake checkout URL + order reference. */
export async function requestSubscriptionWaffoPancakePay(
  planId: number,
): Promise<SubscriptionWaffoPancakePayment> {
  return requestPaymentJson<SubscriptionWaffoPancakePayment>(
    '/subscription/waffo-pancake/pay',
    { plan_id: planId },
    copy.pages.consoleWallet.subscription.errors.gatewayFailed,
  )
}

/** GET /user/alipay/status — actively query Alipay and settle a paid order. */
export async function fetchAlipayTradeStatus(
  tradeNo: string,
): Promise<AlipayTradeStatus['data']['status']> {
  const payload = await api.get<AlipayTradeStatus>('/user/alipay/status', {
    query: { trade_no: tradeNo },
  })
  return payload.data.status
}

export const topUpRecordsQuery = (page = 1, pageSize = 10) =>
  queryOptions({
    queryKey: ['console', 'topup-records', page, pageSize],
    queryFn: () => api.get<TopUpPage>('/user/topup/self', { query: { p: page, page_size: pageSize } }),
    staleTime: 15_000,
  })

/** One order by trade number, used by the post-payment confirmation poll. */
export async function fetchTopUpRecord(tradeNo: string): Promise<TopUpRecord | null> {
  const page = await api.get<TopUpPage>('/user/topup/self', {
    query: { p: 1, page_size: 20, keyword: tradeNo },
  })
  return page.items.find((item) => item.trade_no === tradeNo) ?? null
}
