/**
 * 侧栏广告（Sidebar Ads）公开读取与展示数据。
 *
 * 后端契约（controller/sidebar_ads.go、router/api-router.go）：
 *  - GET /api/sidebar-ads（匿名）：读取 option `console_setting.sidebar_ads`，
 *    返回规范化后的
 *    `{ images: [{ image, url } × 3], texts: [{ text, url } × 3],
 *       manual_expires: { slot: unix }, rentable: [slot] }`；
 *  - PUT /api/sidebar-ads（RootAuth）：严格校验并保存，返回同样形状的数据。
 *
 * 后端会补齐 3 个槽位、过滤过期 manual_expires、丢弃不安全 URL 与超长文字。
 * 前端仍按同一规则再规范化一次：缓存、旧响应或测试夹具中的 `javascript:`、
 * `data:`、协议相对地址等都不会进入 DOM。所有字段只作为 React 文本或受限
 * 属性渲染，不拼 HTML、不写日志、不把链接写进 URL。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

export const SIDEBAR_ADS_IMAGE_SLOTS = ['image_1', 'image_2', 'image_3'] as const
export const SIDEBAR_ADS_TEXT_SLOTS = ['text_1', 'text_2', 'text_3'] as const
export const SIDEBAR_ADS_SLOT_KEYS = [
  ...SIDEBAR_ADS_IMAGE_SLOTS,
  ...SIDEBAR_ADS_TEXT_SLOTS,
] as const

export type SidebarAdsImageSlot = (typeof SIDEBAR_ADS_IMAGE_SLOTS)[number]
export type SidebarAdsTextSlot = (typeof SIDEBAR_ADS_TEXT_SLOTS)[number]
export type SidebarAdsSlotKey = (typeof SIDEBAR_ADS_SLOT_KEYS)[number]

export const SIDEBAR_ADS_SLOT_COUNT = 3
export const SIDEBAR_ADS_MAX_TEXT_RUNES = 60

export interface SidebarAdsImage {
  image: string
  url: string
}

export interface SidebarAdsText {
  text: string
  url: string
}

export interface SidebarAds {
  images: SidebarAdsImage[]
  texts: SidebarAdsText[]
  manual_expires: Record<string, number>
  rentable: string[]
}

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as UnknownRecord) : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function isSidebarAdsSlotKey(value: string): value is SidebarAdsSlotKey {
  return (SIDEBAR_ADS_SLOT_KEYS as readonly string[]).includes(value)
}

/** 与 Go `utf8.RuneCountInString` 一致，按 Unicode 码点计数（emoji 算 1 个）。 */
export function sidebarAdsTextLength(value: string): number {
  return Array.from(value).length
}

/**
 * 与后端 `isSafeSidebarAdsURL` 一致：空串、站内相对路径（以单个 `/` 开头）
 * 或 http(s) 绝对地址。拒绝协议相对 `//`、反斜杠、控制字符/空格、userinfo
 * 之外的 scheme（javascript:、data: 等）。空串合法，表示「没有链接」。
 */
export function isSafeAdUrl(raw: string): boolean {
  const value = raw.trim()
  if (value === '') return true
  if (value.includes('\\')) return false
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x20 || code === 0x7f) return false
  }
  if (value.startsWith('/')) {
    if (value.startsWith('//')) return false
    try {
      const parsed = new URL(value, 'http://sidebar-ads.invalid')
      return parsed.origin === 'http://sidebar-ads.invalid' && parsed.pathname.startsWith('/')
    } catch {
      return false
    }
  }
  if (!/^https?:\/\//i.test(value)) return false
  try {
    const parsed = new URL(value)
    return parsed.hostname !== ''
  } catch {
    return false
  }
}

export function emptySidebarAds(): SidebarAds {
  return {
    images: Array.from({ length: SIDEBAR_ADS_SLOT_COUNT }, () => ({ image: '', url: '' })),
    texts: Array.from({ length: SIDEBAR_ADS_SLOT_COUNT }, () => ({ text: '', url: '' })),
    manual_expires: {},
    rentable: [],
  }
}

/**
 * 与后端读侧规范化一致：补齐 3 个槽位，不安全或超长的槽位清空，过期
 * manual_expires 丢弃，rentable 只保留合法槽位并去重（保序）。
 */
export function normalizeSidebarAds(raw: unknown, nowMs: number = Date.now()): SidebarAds {
  const source = record(raw)
  const normalized = emptySidebarAds()

  const rawImages = Array.isArray(source.images) ? source.images : []
  for (let index = 0; index < SIDEBAR_ADS_SLOT_COUNT; index += 1) {
    const slot = record(rawImages[index])
    const image = text(slot.image).trim()
    const url = text(slot.url).trim()
    if (image !== '' && isSafeAdUrl(image) && isSafeAdUrl(url)) {
      normalized.images[index] = { image, url }
    }
  }

  const rawTexts = Array.isArray(source.texts) ? source.texts : []
  for (let index = 0; index < SIDEBAR_ADS_SLOT_COUNT; index += 1) {
    const slot = record(rawTexts[index])
    const value = text(slot.text).trim()
    const url = text(slot.url).trim()
    if (
      value !== '' &&
      sidebarAdsTextLength(value) <= SIDEBAR_ADS_MAX_TEXT_RUNES &&
      isSafeAdUrl(url)
    ) {
      normalized.texts[index] = { text: value, url }
    }
  }

  const nowSeconds = Math.floor(nowMs / 1000)
  const rawExpires = record(source.manual_expires)
  for (const slot of SIDEBAR_ADS_SLOT_KEYS) {
    const rawExpiresAt = rawExpires[slot]
    const expiresAt =
      typeof rawExpiresAt === 'number'
        ? rawExpiresAt
        : typeof rawExpiresAt === 'string' && rawExpiresAt.trim() !== ''
          ? Number(rawExpiresAt)
          : Number.NaN
    if (Number.isFinite(expiresAt) && expiresAt > nowSeconds) {
      normalized.manual_expires[slot] = Math.trunc(expiresAt)
    }
  }

  const rawRentable = Array.isArray(source.rentable) ? source.rentable : []
  const seen = new Set<string>()
  for (const item of rawRentable) {
    const slot = typeof item === 'string' ? item.trim() : ''
    if (!isSidebarAdsSlotKey(slot) || seen.has(slot)) continue
    seen.add(slot)
    normalized.rentable.push(slot)
  }

  return normalized
}

export interface ResolvedSidebarAdsImageAd {
  kind: 'ad'
  slot: SidebarAdsImageSlot
  image: string
  url: string
}

export interface ResolvedSidebarAdsImageRentable {
  kind: 'rentable'
  slot: SidebarAdsImageSlot
}

export type ResolvedSidebarAdsImage =
  | ResolvedSidebarAdsImageAd
  | ResolvedSidebarAdsImageRentable

export interface ResolvedSidebarAdsTextAd {
  kind: 'ad'
  slot: SidebarAdsTextSlot
  text: string
  url: string
}

export interface ResolvedSidebarAdsTextRentable {
  kind: 'rentable'
  slot: SidebarAdsTextSlot
}

export type ResolvedSidebarAdsText = ResolvedSidebarAdsTextAd | ResolvedSidebarAdsTextRentable

export interface ResolvedSidebarAds {
  images: ResolvedSidebarAdsImage[]
  texts: ResolvedSidebarAdsText[]
}

/**
 * 把配置解析成实际要渲染的槽位：内容缺失、URL 不安全、文字超长或
 * manual_expires 已到期时按空槽处理；空槽若在 rentable 中则变成招租占位。
 * 全部槽位都为空（且没有招租占位）时返回空数组，调用方不渲染 rail。
 */
export function resolveSidebarAds(
  ads: SidebarAds,
  nowMs: number = Date.now(),
): ResolvedSidebarAds {
  const nowSeconds = Math.floor(nowMs / 1000)
  const rentable = new Set(ads.rentable.filter(isSidebarAdsSlotKey))

  function isExpired(slot: SidebarAdsSlotKey): boolean {
    const expiresAt = ads.manual_expires[slot]
    return typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt <= nowSeconds
  }

  const images: ResolvedSidebarAdsImage[] = []
  for (let index = 0; index < SIDEBAR_ADS_SLOT_COUNT; index += 1) {
    const slot = SIDEBAR_ADS_IMAGE_SLOTS[index]
    const cell = ads.images[index] ?? { image: '', url: '' }
    const image = text(cell.image).trim()
    const url = text(cell.url).trim()
    if (image !== '' && isSafeAdUrl(image) && isSafeAdUrl(url) && !isExpired(slot)) {
      images.push({ kind: 'ad', slot, image, url })
    } else if (rentable.has(slot)) {
      images.push({ kind: 'rentable', slot })
    }
  }

  const texts: ResolvedSidebarAdsText[] = []
  for (let index = 0; index < SIDEBAR_ADS_SLOT_COUNT; index += 1) {
    const slot = SIDEBAR_ADS_TEXT_SLOTS[index]
    const cell = ads.texts[index] ?? { text: '', url: '' }
    const value = text(cell.text).trim()
    const url = text(cell.url).trim()
    if (
      value !== '' &&
      sidebarAdsTextLength(value) <= SIDEBAR_ADS_MAX_TEXT_RUNES &&
      isSafeAdUrl(url) &&
      !isExpired(slot)
    ) {
      texts.push({ kind: 'ad', slot, text: value, url })
    } else if (rentable.has(slot)) {
      texts.push({ kind: 'rentable', slot })
    }
  }

  return { images, texts }
}

/** 配置里完全没有内容与招租占位；运营页用它展示空态说明。 */
export function isSidebarAdsEmpty(ads: SidebarAds): boolean {
  return (
    ads.images.every((slot) => slot.image.trim() === '') &&
    ads.texts.every((slot) => slot.text.trim() === '') &&
    ads.rentable.length === 0
  )
}

export async function fetchSidebarAds(): Promise<SidebarAds> {
  const raw = await api.get<unknown>('/sidebar-ads', {
    // Public pages call this for anonymous visitors too; an expired session
    // must not bounce them to /login.
    skipUnauthorizedHandler: true,
  })
  return normalizeSidebarAds(raw)
}

export const sidebarAdsQuery = () =>
  queryOptions({
    queryKey: ['sidebar-ads'],
    queryFn: fetchSidebarAds,
    staleTime: 5 * 60_000,
  })
