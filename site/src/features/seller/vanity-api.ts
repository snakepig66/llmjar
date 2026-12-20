/**
 * 渠道靓号 API（/api/user/vanity*）与前端校验。
 *
 * 契约（controller/vanity.go、model/vanity.go）：
 *  - GET /api/user/vanity/quote?number=8888 -> { number, pattern, tier_code,
 *        tier_name, price_sc, available, for_sale }（for_sale=false 表示该号码
 *        当前没有定价，买不了）
 *  - GET /api/user/vanity -> { numbers: [{ id, number, listing_id, tier_code,
 *        pattern, price_sc, created_at }] }（只含本人的号码）
 *  - POST /api/user/vanity/purchase { number, listing_id } -> { number, balance }
 *        402 余额不足、409 号码已被占用、400 号码不可售/渠道不属于本人/渠道已有靓号
 *  - GET /api/user/vanity/showcase?limit= -> { numbers: [...] }（公开展示）
 *
 * 价格全部来自运营配置的分档，前端只显示后端给出的价格，绝不自行定价。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { ApiError } from '@/lib/api'

export const VANITY_MIN_LEN = 4
export const VANITY_MAX_LEN = 12
export const VANITY_QUERY_PREFIX = ['vanity'] as const

export interface VanityQuote {
  number: string
  pattern: string
  tier_code: string
  tier_name: string
  price_sc: number
  available: boolean
  for_sale: boolean
}

export interface VanityNumber {
  id: number
  number: string
  listing_id: number
  tier_code: string
  pattern: string
  price_sc: number
  created_at: number
}

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return ''
}

function int(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}

export function normalizeVanityQuote(raw: unknown): VanityQuote {
  const row = record(raw)
  return {
    number: text(row.number),
    pattern: text(row.pattern),
    tier_code: text(row.tier_code),
    tier_name: text(row.tier_name),
    price_sc: int(row.price_sc),
    available: row.available === true,
    for_sale: row.for_sale === true,
  }
}

export function normalizeVanityNumber(raw: unknown): VanityNumber {
  const row = record(raw)
  return {
    id: int(row.id),
    number: text(row.number),
    listing_id: int(row.listing_id),
    tier_code: text(row.tier_code),
    pattern: text(row.pattern),
    price_sc: int(row.price_sc),
    created_at: int(row.created_at),
  }
}

export function normalizeVanityNumbers(raw: unknown): VanityNumber[] {
  const row = record(raw)
  return Array.isArray(row.numbers) ? row.numbers.map(normalizeVanityNumber) : []
}

/** 号码只允许 4–12 位数字；返回 null 表示通过。 */
export function validateVanityNumberInput(raw: string): 'empty' | 'digits' | 'length' | null {
  const number = raw.trim()
  if (number === '') return 'empty'
  if (!/^\d+$/.test(number)) return 'digits'
  if (number.length < VANITY_MIN_LEN || number.length > VANITY_MAX_LEN) return 'length'
  return null
}

export const vanityNumbersQuery = () =>
  queryOptions({
    queryKey: [...VANITY_QUERY_PREFIX, 'mine'],
    queryFn: async (): Promise<VanityNumber[]> =>
      normalizeVanityNumbers(await api.get('/user/vanity')),
    staleTime: 10_000,
  })

export async function fetchVanityQuote(number: string): Promise<VanityQuote> {
  return normalizeVanityQuote(
    await api.get('/user/vanity/quote', { query: { number } }),
  )
}

export interface VanityPurchaseInput {
  number: string
  listing_id: number
}

export interface VanityPurchaseResult {
  number: VanityNumber
  balance: number
}

export async function purchaseVanity(
  input: VanityPurchaseInput,
): Promise<VanityPurchaseResult> {
  const raw = record(await api.post('/user/vanity/purchase', input))
  return { number: normalizeVanityNumber(raw.number), balance: int(raw.balance) }
}

/** 把后端错误翻成中文；未知错误回落到通用文案。 */
export function vanityErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const message = error.message.toLowerCase()
    if (error.status === 402) return 'SC 余额不足，先获取 SC 再来购买。'
    if (error.status === 409) return '这个号码已经被别人买走了，换一个试试。'
    if (message.includes('not for sale')) return '这个号码当前没有定价，暂不可购买。'
    if (message.includes('does not belong')) return '只能绑定到自己的渠道。'
    if (message.includes('already has a vanity number')) return '该渠道已经有靓号了。'
    if (message.includes('digits only')) return '号码只能是数字。'
    if (message.includes('4 to 12 digits')) return '号码需要 4–12 位数字。'
  }
  return '操作没有完成，请稍后重试。'
}
