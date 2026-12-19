/**
 * IP 直连的门槛与累计充值金额换算。
 *
 * 后端 direct_ip 金额是整数分（int64），展示统一复用 lib/money 的 formatYuan
 * （1 分 = 10,000 微元）。表单输入以元计，换算全程使用字符串 + BigInt，
 * 不经过浮点运算，避免 19.99 * 100 = 1998.999… 这类误差。
 */

import { formatYuan } from '@/lib/money'

const INTEGER_RE = /^[+-]?\d+$/
const YUAN_INPUT_RE = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/
const MICRO_PER_CENT = 10_000n

/** 后端整数（JSON 可能是 number 或字符串）→ 精确 bigint 分。 */
export function centsFromRaw(value: unknown): bigint {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') {
    return Number.isFinite(value) ? BigInt(Math.trunc(value)) : 0n
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!INTEGER_RE.test(trimmed)) return 0n
    try {
      return BigInt(trimmed)
    } catch {
      return 0n
    }
  }
  return 0n
}

/** 元的用户输入（最多两位小数）→ 精确 bigint 分；格式不合法返回 null。 */
export function yuanToCents(raw: string): bigint | null {
  const match = YUAN_INPUT_RE.exec(raw.trim())
  if (!match) return null
  const whole = BigInt(match[2] ?? '0')
  const fraction = BigInt((match[3] ?? '').padEnd(2, '0'))
  const magnitude = whole * 100n + fraction
  return match[1] === '-' ? -magnitude : magnitude
}

/** 精确 bigint 分 → 表单里的元输入（如 12000n → "120"，-4550n → "-45.5"）。 */
export function centsToYuanInput(cents: bigint): string {
  const negative = cents < 0n
  const absolute = negative ? -cents : cents
  const whole = absolute / 100n
  const fraction = absolute % 100n
  if (fraction === 0n) return `${negative ? '-' : ''}${whole}`
  const digits = fraction.toString().padStart(2, '0').replace(/0+$/, '')
  return `${negative ? '-' : ''}${whole}.${digits}`
}

/** 整数分 → "¥20.58"；0 → "¥0"（与 lib/money 的展示规则保持一致）。 */
export function formatCents(cents: bigint): string {
  return formatYuan(cents * MICRO_PER_CENT)
}
