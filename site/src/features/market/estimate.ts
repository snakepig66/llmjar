/**
 * Cost estimation for the model square.
 *
 * Prices are integer micro-yuan per million tokens. The estimate multiplies
 * the reader's own usage numbers by the published price; it is display only
 * and never feeds back into billing. All arithmetic is BigInt so a large
 * usage number cannot lose precision before `formatYuan` renders it.
 */

export interface EstimatePrices {
  input_micro_per_mtok: number | string
  output_micro_per_mtok: number | string
}

export interface UsageEstimate {
  /** Requests per day. */
  requestsPerDay: number
  /** Average input tokens per request. */
  inputTokens: number
  /** Average output tokens per request. */
  outputTokens: number
  /** Days the estimate covers; the UI uses 30 for a month. */
  days: number
}

/** Upper bound per field, so a typo cannot produce an absurd figure. */
export const ESTIMATE_MAX = 100_000_000

const TOKENS_PER_PRICE_UNIT = 1_000_000n

function toBigInt(value: number | string): bigint | null {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? BigInt(value) : null
  }
  const text = value.trim()
  return /^-?\d+$/.test(text) ? BigInt(text) : null
}

/**
 * Parse one usage field typed by the reader: digits only, clamped to
 * `ESTIMATE_MAX`. Anything else (empty, letters, negatives) reads as 0.
 */
export function parseUsageField(raw: string): number {
  const digits = raw.replace(/[^\d]/g, '')
  if (!digits) return 0
  return Math.min(Number(digits.slice(0, 15)), ESTIMATE_MAX)
}

/**
 * Estimated cost in micro-yuan, or null when a price is missing or unusable.
 * Integer division truncates, so the result is never more than one micro-yuan
 * above the exact figure.
 */
export function estimateCostMicro(
  prices: EstimatePrices | undefined,
  usage: UsageEstimate,
): bigint | null {
  if (!prices) return null
  const input = toBigInt(prices.input_micro_per_mtok)
  const output = toBigInt(prices.output_micro_per_mtok)
  if (input === null || output === null) return null

  const requests = BigInt(Math.max(0, Math.trunc(usage.requestsPerDay))) * BigInt(Math.max(0, Math.trunc(usage.days)))
  const perRequest =
    BigInt(Math.max(0, Math.trunc(usage.inputTokens))) * input +
    BigInt(Math.max(0, Math.trunc(usage.outputTokens))) * output
  return (requests * perRequest) / TOKENS_PER_PRICE_UNIT
}
