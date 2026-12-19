/**
 * 运营后台 · 兑换码管理 API 与纯换算工具。
 *
 * 后端契约（router/api-router.go、controller/redemption.go、model/redemption.go，
 * 整组挂 AdminAuth，管理员与超管都可用）：
 *  - GET    /api/redemption/search  分页与筛选：keyword（编号精确或名称前缀）、
 *                                   status（1 未使用 / 2 已禁用 / 3 已使用 / expired）、
 *                                   p、page_size；返回 PageInfo { page, page_size, total, items }
 *  - POST   /api/redemption/        生成 { name, quota, count, expired_time? }，
 *                                   返回新 key 字符串数组；若中途失败会在错误响应
 *                                   的 data 里带回已成功生成的 key。
 *  - PUT    /api/redemption/        全量更新 { id, name, quota, expired_time }
 *  - PUT    /api/redemption/?status_only=true  仅启停 { id, status }
 *  - DELETE /api/redemption/:id     删除单条（软删除）
 *  - POST   /api/redemption/batch   批量删除 { ids }（1–1000 条）
 *  - DELETE /api/redemption/invalid 清理已使用、已禁用、已过期的码，返回条数
 *
 * 额度语义：后端 quota 是系统额度单位，生产 QuotaPerUnit = 1,000,000 且 1,000,000
 * 额度 = ¥1（即 1 额度 = 1 微元）。页面按 /api/status 返回的 quota_per_unit 换算，
 * 读取用 formatYuan 展示，输入用 BigInt 从元精确换算为整数额度，避免浮点误差。
 * status 常量来自 common/constants.go：1 未使用、2 已禁用、3 已使用；过期不是
 * 独立状态，由 status=1 且 expired_time 早于当前时间推导（与后端搜索口径一致）。
 */

import { queryOptions } from '@tanstack/react-query'

import { ApiError, api } from '@/lib/api'
import { formatYuan } from '@/lib/money'

import { DEFAULT_QUOTA_PER_UNIT } from './users-api'

type UnknownRecord = Record<string, unknown>

export const REDEMPTION_PAGE_SIZE = 20
export const REDEMPTION_NAME_MAX_LENGTH = 20
export const REDEMPTION_COUNT_MAX = 100
export const REDEMPTION_STATUS_ENABLED = 1
export const REDEMPTION_STATUS_DISABLED = 2
export const REDEMPTION_STATUS_USED = 3
export const REDEMPTION_FILTER_EXPIRED = 'expired'
/** common.MaxWalletQuota = 1<<53-1，与后端 ValidateWalletQuota 上限一致。 */
export const REDEMPTION_MAX_WALLET_QUOTA = 9_007_199_254_740_991

export type RedemptionStatusKey = 'unused' | 'disabled' | 'used' | 'expired' | 'unknown'
export type RedemptionStatusFilter = 'all' | RedemptionStatusKey

const YUAN_INPUT_RE = /^(\d+)(?:\.(\d{1,6}))?$/
const INTEGER_RE = /^\d+$/
const MICRO_PER_YUAN = 1_000_000n

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

function pick(row: UnknownRecord, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = row[key]
    if (value !== undefined && value !== null) return value
  }
  return undefined
}

function int(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function normalizePerUnit(perUnit: number): bigint {
  const value = Number.isFinite(perUnit) && perUnit > 0 ? Math.trunc(perUnit) : 0
  return BigInt(value > 0 ? value : DEFAULT_QUOTA_PER_UNIT)
}

// ---------------------------------------------------------------------------
// 额度与人民币换算
// ---------------------------------------------------------------------------

/** 系统额度 → 微元（四舍五入），1 元 = 1,000,000 微元，由 formatYuan 展示。 */
export function quotaToMicroYuan(quota: number, perUnit: number): bigint {
  const unit = normalizePerUnit(perUnit)
  const exact = BigInt(Math.trunc(Math.max(0, quota))) * MICRO_PER_YUAN
  return (exact + unit / 2n) / unit
}

/** 系统额度 → 人民币展示字符串，如 quota=10000000、perUnit=1000000 → ¥10.00。 */
export function formatQuotaYuan(quota: number, perUnit: number): string {
  return formatYuan(quotaToMicroYuan(quota, perUnit))
}

/** 系统额度 → 表单里的元输入（最多 6 位小数，去掉末尾 0）。 */
export function quotaToYuanInput(quota: number, perUnit: number): string {
  const micros = quotaToMicroYuan(quota, perUnit)
  const whole = micros / MICRO_PER_YUAN
  const fraction = micros % MICRO_PER_YUAN
  if (fraction === 0n) return whole.toString()
  const digits = fraction.toString().padStart(6, '0').replace(/0+$/, '')
  return `${whole}.${digits}`
}

export type QuotaYuanCheck =
  | { ok: true; quota: number }
  | { ok: false; reason: 'format' | 'positive' | 'range' }

/** 人民币元输入（最多 6 位小数）→ 系统额度；全程 BigInt，非法返回错误原因。 */
export function checkQuotaYuanInput(raw: string, perUnit: number): QuotaYuanCheck {
  const match = YUAN_INPUT_RE.exec(raw.trim())
  if (!match) return { ok: false, reason: 'format' }
  const whole = BigInt(match[1] ?? '0')
  const fraction = BigInt((match[2] ?? '').padEnd(6, '0'))
  const micros = whole * MICRO_PER_YUAN + fraction
  if (micros <= 0n) return { ok: false, reason: 'positive' }
  const unit = normalizePerUnit(perUnit)
  const quota = (micros * unit + 500_000n) / MICRO_PER_YUAN
  if (quota <= 0n) return { ok: false, reason: 'positive' }
  if (quota > BigInt(REDEMPTION_MAX_WALLET_QUOTA)) return { ok: false, reason: 'range' }
  return { ok: true, quota: Number(quota) }
}

/** 生成数量输入：1–100 的整数，非法返回 null。 */
export function parseRedemptionCount(raw: string): number | null {
  const trimmed = raw.trim()
  if (!INTEGER_RE.test(trimmed)) return null
  const count = Number(trimmed)
  if (!Number.isSafeInteger(count) || count < 1 || count > REDEMPTION_COUNT_MAX) return null
  return count
}

// ---------------------------------------------------------------------------
// 数据形状
// ---------------------------------------------------------------------------

export interface Redemption {
  id: number
  user_id: number
  key: string
  status: number
  name: string
  quota: number
  created_time: number
  redeemed_time: number
  expired_time: number
  used_user_id: number
}

export function normalizeRedemption(raw: unknown): Redemption {
  const row = record(raw)
  return {
    id: int(pick(row, 'id', 'Id', 'ID')),
    user_id: int(pick(row, 'user_id', 'UserId', 'UserID')),
    key: text(pick(row, 'key', 'Key')),
    status: int(pick(row, 'status', 'Status')),
    name: text(pick(row, 'name', 'Name')),
    quota: int(pick(row, 'quota', 'Quota')),
    created_time: int(pick(row, 'created_time', 'CreatedTime')),
    redeemed_time: int(pick(row, 'redeemed_time', 'RedeemedTime')),
    expired_time: int(pick(row, 'expired_time', 'ExpiredTime')),
    used_user_id: int(pick(row, 'used_user_id', 'UsedUserId', 'UsedUserID')),
  }
}

export interface RedemptionPage {
  page: number
  page_size: number
  total: number
  items: Redemption[]
}

/**
 * 行状态：已使用/已禁用按原始 status；未使用但在过期时间之后视为已过期，
 * 与 model.SearchRedemptions 的 status=expired 口径一致。
 */
export function redemptionStatusKey(
  row: Pick<Redemption, 'status' | 'expired_time'>,
  now: number = Math.floor(Date.now() / 1000),
): RedemptionStatusKey {
  if (row.status === REDEMPTION_STATUS_USED) return 'used'
  if (row.status === REDEMPTION_STATUS_DISABLED) return 'disabled'
  if (row.status === REDEMPTION_STATUS_ENABLED) {
    if (row.expired_time > 0 && row.expired_time < now) return 'expired'
    return 'unused'
  }
  return 'unknown'
}

function statusFilterParam(status: RedemptionStatusFilter): string | undefined {
  if (status === 'all') return undefined
  if (status === 'unused') return String(REDEMPTION_STATUS_ENABLED)
  if (status === 'expired') return REDEMPTION_FILTER_EXPIRED
  if (status === 'disabled') return String(REDEMPTION_STATUS_DISABLED)
  if (status === 'used') return String(REDEMPTION_STATUS_USED)
  return undefined
}

/** 列表只展示脱敏 key；完整 key 仅在复制事件或生成弹窗里流转。 */
export function maskRedemptionKey(key: string): string {
  if (key.length <= 12) return '•'.repeat(key.length)
  return `${key.slice(0, 6)}••••••••${key.slice(-6)}`
}

function normalizeKeyList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((value): value is string => typeof value === 'string' && value.length > 0)
}

/**
 * 生成接口中途失败时，后端会把已成功创建的 key 放在错误响应的 data 里。
 * 返回这些 key，供页面保留展示、避免运营丢失已生成的兑换码。
 */
export function createdKeysFromError(error: unknown): string[] {
  if (!(error instanceof ApiError)) return []
  const payload = error.details
  if (!payload || typeof payload !== 'object') return []
  return normalizeKeyList(record(payload).data)
}

// ---------------------------------------------------------------------------
// 查询与写操作
// ---------------------------------------------------------------------------

export function adminRedemptionsQuery(input: {
  page: number
  pageSize: number
  keyword: string
  status: RedemptionStatusFilter
}) {
  const keyword = input.keyword.trim()
  const status = statusFilterParam(input.status)
  return queryOptions({
    queryKey: ['admin', 'redemptions', input.page, input.pageSize, keyword, input.status],
    queryFn: async (): Promise<RedemptionPage> => {
      const raw = await api.get<unknown>('/redemption/search', {
        query: {
          keyword: keyword || undefined,
          status,
          p: input.page,
          page_size: input.pageSize,
        },
      })
      const row = record(raw)
      let items: unknown[] = []
      if (Array.isArray(raw)) items = raw
      else if (Array.isArray(row.items)) items = row.items
      return {
        page: int(row.page) || input.page,
        page_size: int(row.page_size) || input.pageSize,
        total: int(row.total),
        items: items.map(normalizeRedemption).filter((item) => item.id > 0),
      }
    },
    staleTime: 10_000,
  })
}

export interface RedemptionCreateInput {
  name: string
  quota: number
  count: number
  expired_time: number
}

export interface RedemptionUpdateInput {
  id: number
  name: string
  quota: number
  expired_time: number
}

export async function createRedemptions(input: RedemptionCreateInput): Promise<string[]> {
  const raw = await api.post<unknown>('/redemption/', input)
  return normalizeKeyList(raw)
}

export function updateRedemption(input: RedemptionUpdateInput): Promise<unknown> {
  return api.put<unknown>('/redemption/', input)
}

export function updateRedemptionStatus(id: number, status: number): Promise<unknown> {
  return api.put<unknown>('/redemption/?status_only=true', { id, status })
}

export function deleteRedemption(id: number): Promise<unknown> {
  return api.delete<unknown>(`/redemption/${id}`)
}

export function deleteInvalidRedemptions(): Promise<number> {
  return api.delete<unknown>('/redemption/invalid').then(int)
}

export function deleteRedemptionsBatch(ids: number[]): Promise<number> {
  return api.post<unknown>('/redemption/batch', { ids }).then(int)
}
