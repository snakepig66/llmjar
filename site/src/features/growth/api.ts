/**
 * 成长与权益 API（路由挂在 /api 下，UserAuth）。
 *
 * 契约（controller/growth.go、model/growth.go）：
 *  - GET /api/growth/tiers
 *        -> { tiers: [{ level, name, min_growth, benefits }] }，按 level 升序
 *  - GET /api/user/growth
 *        -> { growth, tier|null, next_tier|null,
 *             progress: { current, span, remaining, to_next, percent } }
 *  - GET /api/user/growth/history?page=&page_size=
 *        -> PageInfo<{ id, trade_no, money_cents, growth, created_at }>
 *        （按 created_at DESC, id DESC；只含当前用户的成功充值）
 *  - GET /api/user/growth/adjustments?page=&page_size=
 *        -> PageInfo<{ id, delta, reason, created_at }>
 *        （运营手工调整记录，只含当前用户；delta 带符号）
 *
 * 响应做防御性归一化：缺字段落到安全的零值/空列表；progress 缺失时按
 * tier / next_tier / growth 反推，保证进度条不会因字段缺失而崩溃。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { centsFromRaw } from '@/features/direct-ip/money'

import {
  GROWTH_ADJUSTMENT_PAGE_SIZE,
  GROWTH_HISTORY_PAGE_SIZE,
  GROWTH_MAX_FREE_WINDOW_MODELS,
  type FreeWindowConfig,
  type FreeWindowState,
  type GrowthAdjustmentItem,
  type GrowthAdjustmentPage,
  type GrowthAdjustmentResult,
  type GrowthMedal,
  type GrowthHistoryItem,
  type GrowthHistoryPage,
  type GrowthProgress,
  type GrowthStatus,
  type GrowthTier,
} from './types'

export const GROWTH_QUERY_PREFIX = ['growth'] as const

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

function int(value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}

function nonNegativeInt(value: unknown, fallback: number): number {
  const parsed = int(value, fallback)
  return parsed >= 0 ? parsed : fallback
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

export function normalizeGrowthTier(raw: unknown): GrowthTier {
  const row = record(raw)
  return {
    level: int(row.level),
    name: text(row.name),
    min_growth: int(row.min_growth),
    benefits: text(row.benefits),
  }
}

function normalizeNullableTier(raw: unknown): GrowthTier | null {
  if (!raw || typeof raw !== 'object') return null
  return normalizeGrowthTier(raw)
}

/** 接受 { tiers: [...] } 与裸数组两种形状；保持后端返回的顺序。 */
export function normalizeTierList(raw: unknown): GrowthTier[] {
  const row = record(raw)
  const list = Array.isArray(raw) ? raw : Array.isArray(row.tiers) ? row.tiers : []
  return list.map(normalizeGrowthTier)
}

function normalizeProgress(
  raw: unknown,
  growth: number,
  tier: GrowthTier | null,
  nextTier: GrowthTier | null,
): GrowthProgress {
  const row = record(raw)
  const base = tier ? tier.min_growth : 0
  const fallbackCurrent = Math.max(0, growth - base)
  const fallbackSpan = nextTier ? Math.max(0, nextTier.min_growth - base) : 0
  const fallbackToNext = nextTier ? Math.max(0, nextTier.min_growth - growth) : 0

  const current = nonNegativeInt(row.current, fallbackCurrent)
  const span = nonNegativeInt(row.span, fallbackSpan)
  const toNext = nonNegativeInt(row.to_next ?? row.remaining, fallbackToNext)
  const remaining = nonNegativeInt(row.remaining, toNext)

  let percent = 0
  if (typeof row.percent === 'number' && Number.isFinite(row.percent)) {
    percent = Math.min(100, Math.max(0, Math.trunc(row.percent)))
  } else if (!nextTier) {
    percent = tier ? 100 : 0
  } else if (span > 0) {
    percent = Math.min(100, Math.max(0, Math.floor((current / span) * 100)))
  }

  return { current, span, remaining, to_next: toNext, percent }
}

export function normalizeGrowthMedal(raw: unknown): GrowthMedal {
  const row = record(raw)
  return {
    code: text(row.code),
    name: text(row.name),
    description: text(row.description),
    icon: text(row.icon),
    min_growth: nonNegativeInt(row.min_growth, 0),
    sort: nonNegativeInt(row.sort, 0),
    earned: row.earned === true,
    purchased: row.purchased === true,
  }
}

/** 接受 { medals: [...] } 与裸数组两种形状；保持后端返回的顺序。 */
export function normalizeMedalList(raw: unknown): GrowthMedal[] {
  const row = record(raw)
  const list = Array.isArray(raw) ? raw : Array.isArray(row.medals) ? row.medals : []
  return list.map(normalizeGrowthMedal)
}

export function normalizeGrowthStatus(raw: unknown): GrowthStatus {
  const row = record(raw)
  const growth = int(row.growth)
  const tier = normalizeNullableTier(row.tier)
  const nextTier = normalizeNullableTier(row.next_tier)
  const medals = normalizeMedalList(row.medals)
  const earned = medals.filter((medal) => medal.earned).length
  return {
    growth,
    tier,
    next_tier: nextTier,
    progress: normalizeProgress(row.progress, growth, tier, nextTier),
    medals,
    earned_medals: nonNegativeInt(row.earned_medals, earned),
  }
}

export function normalizeGrowthHistoryItem(raw: unknown): GrowthHistoryItem {
  const row = record(raw)
  return {
    id: int(row.id),
    trade_no: text(row.trade_no),
    money_cents: centsFromRaw(row.money_cents),
    growth: int(row.growth),
    created_at: int(row.created_at),
  }
}

export function normalizeGrowthHistoryPage(
  raw: unknown,
  page: number,
  pageSize: number,
): GrowthHistoryPage {
  const row = record(raw)
  const items = Array.isArray(row.items)
    ? row.items.map(normalizeGrowthHistoryItem)
    : []
  return {
    page: nonNegativeInt(row.page, page),
    page_size: nonNegativeInt(row.page_size, pageSize),
    total: nonNegativeInt(row.total, items.length),
    items,
  }
}

export const growthTiersQuery = () =>
  queryOptions({
    queryKey: [...GROWTH_QUERY_PREFIX, 'tiers'],
    queryFn: async (): Promise<GrowthTier[]> =>
      normalizeTierList(await api.get('/growth/tiers')),
    staleTime: 10_000,
  })

export const growthStatusQuery = () =>
  queryOptions({
    queryKey: [...GROWTH_QUERY_PREFIX, 'user', 'status'],
    queryFn: async (): Promise<GrowthStatus> =>
      normalizeGrowthStatus(await api.get('/user/growth')),
    staleTime: 10_000,
  })

export const growthHistoryQuery = (
  page = 1,
  pageSize: number = GROWTH_HISTORY_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...GROWTH_QUERY_PREFIX, 'user', 'history', page, pageSize],
    queryFn: async (): Promise<GrowthHistoryPage> => {
      const data = await api.get('/user/growth/history', {
        query: { page, page_size: pageSize },
      })
      return normalizeGrowthHistoryPage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

export function normalizeGrowthAdjustmentItem(raw: unknown): GrowthAdjustmentItem {
  const row = record(raw)
  return {
    id: int(row.id),
    delta: int(row.delta),
    reason: text(row.reason),
    created_at: int(row.created_at),
  }
}

export function normalizeGrowthAdjustmentPage(
  raw: unknown,
  page: number,
  pageSize: number,
): GrowthAdjustmentPage {
  const row = record(raw)
  const items = Array.isArray(row.items)
    ? row.items.map(normalizeGrowthAdjustmentItem)
    : []
  return {
    page: nonNegativeInt(row.page, page),
    page_size: nonNegativeInt(row.page_size, pageSize),
    total: nonNegativeInt(row.total, items.length),
    items,
  }
}

export const growthAdjustmentsQuery = (
  page = 1,
  pageSize: number = GROWTH_ADJUSTMENT_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...GROWTH_QUERY_PREFIX, 'user', 'adjustments', page, pageSize],
    queryFn: async (): Promise<GrowthAdjustmentPage> => {
      const data = await api.get('/user/growth/adjustments', {
        query: { page, page_size: pageSize },
      })
      return normalizeGrowthAdjustmentPage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

/** POST /api/growth/adjust 的返回做同样的防御性归一化。 */
export function normalizeGrowthAdjustmentResult(
  raw: unknown,
): GrowthAdjustmentResult {
  const row = record(raw)
  return {
    user_id: int(row.user_id),
    growth: int(row.growth),
    delta: int(row.delta),
    ref: text(row.ref),
  }
}

/** 模型清单做与后端一致的防御性归一化：去空白、去空串、去重、限量。 */
export function normalizeFreeWindowModels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const models: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const name = text(item).trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    models.push(name)
    if (models.length >= GROWTH_MAX_FREE_WINDOW_MODELS) break
  }
  return models
}

export function normalizeFreeWindowConfig(raw: unknown): FreeWindowConfig {
  const row = record(raw)
  return {
    enabled: row.enabled === true,
    hours: nonNegativeInt(row.hours, 0),
    min_tier_level: nonNegativeInt(row.min_tier_level, 0),
    models: normalizeFreeWindowModels(row.models),
    renew_price_sc_per_hour: nonNegativeInt(row.renew_price_sc_per_hour, 0),
    renew_max_hours: nonNegativeInt(row.renew_max_hours, 24),
  }
}

export function normalizeFreeWindowState(raw: unknown): FreeWindowState {
  const row = record(raw)
  const config = normalizeFreeWindowConfig(row)
  const startsAt = nonNegativeInt(row.starts_at, 0)
  const expiresAt = nonNegativeInt(row.expires_at, 0)
  return {
    ...config,
    eligible: row.eligible === true,
    active: row.active === true,
    can_start: row.can_start === true,
    week_key: text(row.week_key),
    starts_at: startsAt,
    expires_at: expiresAt,
    remaining_seconds: nonNegativeInt(row.remaining_seconds, 0),
    renew_price_sc_per_hour: nonNegativeInt(row.renew_price_sc_per_hour, 0),
    renew_max_hours: nonNegativeInt(row.renew_max_hours, 0),
    can_renew: row.can_renew === true,
  }
}

/**
 * GET /api/user/free-window：当前周的窗口状态。
 *
 * 窗口进行中时 remaining_seconds 是快照值，页面按加载时刻展示；需要精确剩余
 * 时间时重新拉取即可。
 */
export const freeWindowQuery = () =>
  queryOptions({
    queryKey: [...GROWTH_QUERY_PREFIX, 'user', 'free-window'],
    queryFn: async (): Promise<FreeWindowState> =>
      normalizeFreeWindowState(await api.get('/user/free-window')),
    staleTime: 10_000,
  })

/** POST /api/user/free-window/start：开启本周窗口，返回开启后的状态。 */
export async function startFreeWindow(): Promise<FreeWindowState> {
  return normalizeFreeWindowState(await api.post('/user/free-window/start', {}))
}

/** POST /api/user/free-window/renew：用 SC 续期，返回延长后的状态与余额。 */
export async function renewFreeWindow(hours: number): Promise<{
  state: FreeWindowState
  balance: number
}> {
  const raw = (await api.post('/user/free-window/renew', { hours })) as Record<string, unknown>
  const balance = Number(raw?.balance)
  return {
    state: normalizeFreeWindowState(raw?.state),
    balance: Number.isFinite(balance) ? Math.trunc(balance) : 0,
  }
}
