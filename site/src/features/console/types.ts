/**
 * Console API shapes for the buyer workspace.
 *
 * Money values are integer 微元 and must only be rendered through
 * lib/money.ts. Token counts are plain integers and are safe to display
 * directly. Timestamps arrive as RFC 3339 strings from Go's time.Time.
 */

export interface PageInfo<T> {
  page: number
  page_size: number
  total: number
  items: T[]
}

/** Upstream /api/token row (the key itself is masked by the backend). */
export interface TokenRecord {
  id: number
  user_id: number
  key: string
  status: number
  name: string
  created_time: number
  accessed_time: number
  expired_time: number
  remain_quota: number
  unlimited_quota: boolean
  model_limits_enabled: boolean
  model_limits: string
  allow_ips: string | null
  used_quota: number
  group: string
  cross_group_retry: boolean
  allow_user_quota_query?: boolean
  auto_groups?: string[]
  key_type?: 'standard' | 'shared'
}

export const TOKEN_STATUS_ENABLED = 1
export const TOKEN_STATUS_DISABLED = 2
export const TOKEN_STATUS_EXPIRED = 3
export const TOKEN_STATUS_EXHAUSTED = 4

export type Strategy = 'cheapest' | 'balanced' | 'stable'

export type ModelScope = 'all' | 'selected'

export const STRATEGIES: Strategy[] = ['cheapest', 'balanced', 'stable']

/** GET/PUT /api/marketplace/key/pref */
export interface KeyPref {
  token_id: number
  strategy: Strategy
  /** all = every marketplace model; selected = only the rows in models. */
  model_scope: ModelScope
  /** Multiplier cap in milli (850 = 0.85x); 0 means no cap. */
  price_cap_milli: number
  prefer_seller_ids: number[]
  block_seller_ids: number[]
  only_seller_id: number
  allow_fallback: boolean
  rpm: number
  /** Route only through official-kind channels. */
  official_only: boolean
  models: KeyModel[]
}

/** GET /api/marketplace/key/models */
export interface KeyModel {
  model: string
  /** Per-model multiplier cap in milli; 0 inherits the key cap. */
  price_cap_milli: number
  added_at: number
}

export interface ConsoleKey {
  token: TokenRecord
  pref: KeyPref | null
}

export interface KeyDetail {
  token: TokenRecord
  pref: KeyPref | null
  models: KeyModel[]
}

/**
 * Billing tier stored on a historical record. New requests are always `flat`;
 * older rows keep whatever tier they were billed at, so this stays a raw
 * string and the UI never interprets it.
 */
export type UsageTier = string

/**
 * One row of GET /api/marketplace/records/usage. Amounts are 微元. The
 * telemetry and cost fields are additive JSON additions — console clients
 * without them keep working.
 */
export interface UsageRecord {
  request_id: string
  model: string
  seller_id: number
  /** official / plan / third_party. */
  channel_type: string
  tier: UsageTier
  tier_label: string
  /** 令牌分组快照 (token-group snapshot at request time). */
  token_group: string
  /** 令牌名; empty when the token has been deleted. */
  token_name: string
  /** 买家自己的令牌 id；仅用于删除后的显示兜底（Key #id）。 */
  token_id?: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cache_hit_tokens: number
  search_count: number
  fetch_count: number
  tool_debit_micro: number
  /** 分享者设定的计价比例 (1000 = 100%). */
  multiplier_milli: number
  platform_fee_micro: number | string
  seller_credit_micro: number | string
  official_cost_micro: number
  total_debit_micro: number
  saved_micro: number
  /** saved_permille = saved / official × 1000; 0 when official = 0. */
  saved_permille: number
  /** 首字耗时 ms; 0 = 未记录. */
  first_token_ms: number
  /** 总耗时 ms. */
  latency_ms: number
  is_stream: boolean
  /** 买方协议 (openai-chat / anthropic-messages / …). */
  endpoint: string
  converted: boolean
  /**
   * 上游模型 id: the raw model the upstream reported before the marketplace
   * rewrote it. Empty or absent when the response carried no model.
   */
  upstream_model?: string
  source?: 'plaza' | 'market'
  usage_estimated: boolean
  status: string
  created_at: string
}

export interface UsageRecordDetail extends UsageRecord {
  retry_chain: string
}

/** GET /api/marketplace/records/usage/summary — buyer aggregate stats (买方汇总). */
export interface UsageSummary {
  request_count: number
  success_count: number
  /** -1 = no sample. */
  success_rate_milli: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  /** 实付合计. */
  total_debit_micro: number | string
  /** saved_micro合计. */
  saved_micro: number | string
  /** 首字平均 ms; 0 = 无数据. */
  avg_first_token_ms: number
  /** 总耗时平均 ms. */
  avg_latency_ms: number
}

export interface UsageDayStat {
  date: string
  requests: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  tokens: number
  total_debit_micro: number
  saved_micro: number
}

/** GET /api/marketplace/records/usage/stats */
export interface UsageStats {
  days: number
  start: string
  end: string
  items: UsageDayStat[]
}

/** GET /api/marketplace/wallet */
export interface WalletSummary {
  balance_micro: number | string
  month_spend_micro: number | string
  month_saved_micro: number | string
}

/** GET /api/marketplace/wallet/ledger */
export interface WalletLedgerEntry {
  request_id: string
  entry_type: string
  amount_micro: number | string
  status: string
  created_at: string
}

/** A ledger row or a top-up order in the unified wallet stream. */
export type WalletTransactionKind = 'usage' | 'refund' | 'topup'

/**
 * GET /api/marketplace/wallet/transactions
 *
 * amount_micro is signed for ledger rows and the credited quota for top-ups.
 * money is what the buyer actually paid for a top-up and is absent on ledger
 * rows. reference is the request id or the top-up trade number.
 */
export interface WalletTransaction {
  id: string
  kind: WalletTransactionKind
  amount_micro: number | string
  status: string
  reference: string
  money?: number | string
  created_at: string
}

export interface KeyPrefInput {
  token_id: number
  strategy: Strategy
  model_scope: ModelScope
  price_cap_milli: number
  prefer_seller_ids: number[]
  block_seller_ids: number[]
  only_seller_id: number
  allow_fallback: boolean
  rpm: number
  official_only: boolean
}

/** One-shot POST /marketplace/key body (presets are expanded by the UI). */
export interface CreateKeyInput {
  key_type?: 'standard' | 'shared'
  /** Empty lets the backend assign "Key N". */
  name: string
  strategy: Strategy
  model_scope: ModelScope
  /** null = unlimited spend cap; otherwise integer micro-yuan. */
  spend_cap_micro: number | null
  price_cap_milli: number
  rpm: number
  prefer_seller_ids: number[]
  block_seller_ids: number[]
  only_seller_id: number
  allow_fallback: boolean
  official_only: boolean
  /** Unix seconds; -1 means never expires. */
  expired_time: number
  /** One IP or CIDR per line; empty means no restriction. */
  allow_ips: string
  models: { model: string; price_cap_milli: number }[]
}

export interface CreateKeyResult {
  id: number
  name: string
  key_type?: 'standard' | 'shared'
  /** Returned exactly once by the create call. */
  key: string
  model_scope: ModelScope
  models: KeyModel[]
  strategy: Strategy
}

/** PUT /api/marketplace/key/token */
export interface KeyTokenLimitsInput {
  token_id: number
  /** Unix seconds; -1 means never expires. */
  expired_time: number
  /** One IP or CIDR per line; empty means no restriction. */
  allow_ips: string
}

export interface KeyTokenLimits {
  expired_time: number
  allow_ips: string
}

/** GET /api/user/topup/info */
export interface TopupPayMethod {
  name: string
  type: string
  color?: string
  icon?: string
  min_topup?: string
}

/** One Waffo payment channel from GET /api/user/topup/info (waffo_pay_methods). */
export interface WaffoPayMethod {
  name: string
  icon?: string
  /** Waffo API payment type; may be comma-separated. */
  payMethodType: string
  /** Waffo API payment name; empty lets Waffo auto-select. */
  payMethodName: string
}

/** One Creem product from GET /api/user/topup/info (creem_products). */
export interface CreemProduct {
  productId: string
  name: string
  price: number
  currency: string
  /** Credited quota in 微元 (1 元 = 1_000_000). */
  quota: number
}

export interface TopupInfo {
  enable_online_topup: boolean
  enable_alipay_topup?: boolean
  enable_stripe_topup?: boolean
  enable_creem_topup?: boolean
  enable_waffo_topup?: boolean
  enable_waffo_pancake_topup?: boolean
  alipay_min_topup?: number
  stripe_min_topup?: number
  waffo_min_topup?: number
  waffo_pancake_min_topup?: number
  enable_redemption?: boolean
  pay_methods: TopupPayMethod[] | null
  /** The backend sends the configured Creem products as a JSON string. */
  creem_products?: CreemProduct[] | string | null
  /** Null when the Waffo gateway is disabled. */
  waffo_pay_methods?: WaffoPayMethod[] | null
  min_topup: number
  amount_options: number[] | null
  discount: Record<string, number> | null
  topup_link: string
  payment_compliance_confirmed?: boolean
}

/** POST /api/user/pay — epay never wraps this answer in an envelope. */
export interface EpayPayment {
  message: string
  data: Record<string, string>
  url: string
  trade_no?: string
}

/** POST /api/user/alipay/pay — alipay direct web payment redirect. */
export interface AlipayPayment {
  message: string
  data: {
    trade_no: string
    pay_url: string
    total_amount: string
  }
}

/** POST /api/user/stripe/pay — Stripe Checkout hosted page. */
export interface StripePayment {
  pay_link: string
}

/** POST /api/user/creem/pay — Creem checkout URL and order reference. */
export interface CreemPayment {
  checkout_url: string
  /** Our trade number (reference_id), used for the return poll. */
  order_id: string
}

/** POST /api/user/waffo/pay — Waffo hosted payment URL and order number. */
export interface WaffoPayment {
  payment_url: string
  /** Our merchant order number (trade_no), used for the return poll. */
  order_id: string
}

/** POST /api/user/waffo-pancake/pay — Pancake hosted checkout session. */
export interface WaffoPancakePayment {
  checkout_url: string
  /** Our trade number (trade_no), used for the return poll. */
  order_id: string
  session_id?: string
  expires_at?: string
  token?: string
  token_expires_at?: string
}

/** POST /api/subscription/stripe/pay — Stripe Checkout for one plan. */
export interface SubscriptionStripePayment {
  pay_link: string
}

/** POST /api/subscription/creem/pay — Creem checkout for one plan. */
export interface SubscriptionCreemPayment {
  checkout_url: string
  /** Our trade number (reference_id), used for the return poll. */
  order_id: string
}

/** POST /api/subscription/waffo-pancake/pay — Pancake checkout for one plan. */
export interface SubscriptionWaffoPancakePayment {
  checkout_url: string
  /** Our trade number (trade_no), used for the return poll. */
  order_id: string
  session_id?: string
  expires_at?: string
  token?: string
  token_expires_at?: string
}

/** GET /api/user/alipay/status — active trade query and local settlement. */
export interface AlipayTradeStatus {
  message: string
  data: {
    status: 'success' | 'pending' | 'closed'
  }
}

/** GET /api/user/topup/self — one recharge order. */
export interface TopUpRecord {
  id: number
  user_id: number
  amount: number
  money: number
  trade_no: string
  payment_method: string
  payment_provider: string
  create_time: number
  complete_time: number
  status: string
}
