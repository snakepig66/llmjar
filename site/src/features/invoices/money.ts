/**
 * 发票金额与税率换算。
 *
 * 后端金额是整数分，税率是基点（basis points）：600 = 6%，5000 = 50%；
 * tax_cents = round(amount_cents * tax_rate_bps / 10000)（half away from zero），
 * face_amount_cents = amount_cents + tax_cents。这里与后端一样全程使用
 * bigint 整数运算，不经过浮点。
 *
 * 分↔元解析/展示复用 direct-ip/money（与后端复用同一套充值累计换算一致）。
 */

export {
  centsFromRaw,
  centsToYuanInput,
  formatCents,
  yuanToCents,
} from '@/features/direct-ip/money'

/** 与 model/invoice.go 的 decimal half-away-from-zero 一致；金额与税率非负。 */
export function invoiceTaxCents(amountCents: bigint, taxRateBps: number): bigint {
  if (amountCents <= 0n || !Number.isFinite(taxRateBps) || taxRateBps <= 0) return 0n
  const bps = BigInt(Math.trunc(taxRateBps))
  return (amountCents * bps + 5000n) / 10000n
}

export function invoiceFaceCents(amountCents: bigint, taxRateBps: number): bigint {
  return amountCents + invoiceTaxCents(amountCents, taxRateBps)
}

/** 基点 → 百分比输入框文本：600 → "6"，650 → "6.5"，1 → "0.01"，0 → "0"。 */
export function bpsToPercentInput(taxRateBps: number): string {
  const safe = Number.isFinite(taxRateBps) && taxRateBps > 0 ? Math.trunc(taxRateBps) : 0
  const whole = Math.floor(safe / 100)
  const fraction = safe % 100
  if (fraction === 0) return String(whole)
  const digits = String(fraction).padStart(2, '0').replace(/0+$/, '')
  return `${whole}.${digits}`
}

/** 基点 → 展示用税率：600 → "6%"，650 → "6.5%"，1 → "0.01%"。 */
export function formatTaxRatePercent(taxRateBps: number): string {
  return `${bpsToPercentInput(taxRateBps)}%`
}

/** 百分比输入 → 基点；只接受非负、最多两位小数，非法返回 null。 */
export function percentToBps(raw: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim())
  if (!match) return null
  const whole = Number(match[1])
  if (!Number.isSafeInteger(whole)) return null
  const fraction = Number((match[2] ?? '').padEnd(2, '0'))
  const bps = whole * 100 + fraction
  return Number.isSafeInteger(bps) ? bps : null
}
