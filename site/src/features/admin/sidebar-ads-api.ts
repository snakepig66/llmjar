/**
 * 侧栏广告运营配置 API、表单模型与校验（/console/ops/sidebar-ads，root-only）。
 *
 * 后端契约（controller/sidebar_ads.go、router/api-router.go）：
 *  - GET /api/sidebar-ads（匿名）读取规范化配置；
 *  - PUT /api/sidebar-ads（RootAuth）按同一规范化规则严格校验并保存：
 *    最多 3 个图片槽、3 个文字槽；URL 仅允许空、站内 `/...` 或 http(s)；
 *    文字 ≤60 个字符；manual_expires 的 key 必须是已知槽位且为未来 Unix 秒；
 *    rentable 只允许已知槽位（重复会去重）。失败返回 400 英文 message。
 *
 * 表单里到期时间以 Asia/Shanghai 的 datetime-local 输入（留空 = 无到期），
 * 提交前换算为 Unix 秒；校验规则与后端一致，避免把注定被拒绝的请求发出去。
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import {
  SIDEBAR_ADS_IMAGE_SLOTS,
  SIDEBAR_ADS_MAX_TEXT_RUNES,
  SIDEBAR_ADS_SLOT_KEYS,
  SIDEBAR_ADS_TEXT_SLOTS,
  isSafeAdUrl,
  normalizeSidebarAds,
  sidebarAdsTextLength,
  type SidebarAds,
  type SidebarAdsSlotKey,
} from '@/features/ads/api'

import { shanghaiInputToUnix, unixToShanghaiInput } from './site-ledger-api'

export interface SidebarAdsPayload {
  images: { image: string; url: string }[]
  texts: { text: string; url: string }[]
  manual_expires: Record<string, number>
  rentable: string[]
}

export interface SidebarAdsImageForm {
  image: string
  url: string
  expiresAt: string
}

export interface SidebarAdsTextForm {
  text: string
  url: string
  expiresAt: string
}

export interface SidebarAdsFormState {
  images: SidebarAdsImageForm[]
  texts: SidebarAdsTextForm[]
  rentable: Record<SidebarAdsSlotKey, boolean>
}

export type SidebarAdsFieldErrors = Record<string, string>

export function emptySidebarAdsForm(): SidebarAdsFormState {
  const rentable = Object.fromEntries(
    SIDEBAR_ADS_SLOT_KEYS.map((slot) => [slot, false]),
  ) as Record<SidebarAdsSlotKey, boolean>
  return {
    images: SIDEBAR_ADS_IMAGE_SLOTS.map(() => ({ image: '', url: '', expiresAt: '' })),
    texts: SIDEBAR_ADS_TEXT_SLOTS.map(() => ({ text: '', url: '', expiresAt: '' })),
    rentable,
  }
}

/** GET 返回的规范化配置 → 表单（到期时间转成 Asia/Shanghai 的 datetime-local）。 */
export function formFromSidebarAds(ads: SidebarAds): SidebarAdsFormState {
  const rentable = Object.fromEntries(
    SIDEBAR_ADS_SLOT_KEYS.map((slot) => [slot, ads.rentable.includes(slot)]),
  ) as Record<SidebarAdsSlotKey, boolean>

  return {
    images: SIDEBAR_ADS_IMAGE_SLOTS.map((slot, index) => {
      const image = ads.images[index] ?? { image: '', url: '' }
      return {
        image: image.image,
        url: image.url,
        expiresAt: unixToShanghaiInput(ads.manual_expires[slot] ?? 0),
      }
    }),
    texts: SIDEBAR_ADS_TEXT_SLOTS.map((slot, index) => {
      const text = ads.texts[index] ?? { text: '', url: '' }
      return {
        text: text.text,
        url: text.url,
        expiresAt: unixToShanghaiInput(ads.manual_expires[slot] ?? 0),
      }
    }),
    rentable,
  }
}

function previewExpires(raw: string, nowMs: number): number | null {
  const expiresAt = shanghaiInputToUnix(raw.trim())
  if (expiresAt === null || expiresAt <= Math.floor(nowMs / 1000)) return null
  return expiresAt
}

/**
 * 表单 → 预览用的广告数据：只保留能通过安全/长度规则的文本，以及未来的
 * 到期时间（与公开读取接口收到的一致），供 SidebarAdsView 复用。
 * 不用于提交；提交走 validateSidebarAdsForm 生成的 payload。
 */
export function formToPreviewAds(
  form: SidebarAdsFormState,
  nowMs: number = Date.now(),
): SidebarAds {
  const manualExpires: Record<string, number> = {}
  for (const [index, slot] of SIDEBAR_ADS_IMAGE_SLOTS.entries()) {
    const expiresAt = previewExpires(form.images[index]?.expiresAt ?? '', nowMs)
    if (expiresAt !== null) manualExpires[slot] = expiresAt
  }
  for (const [index, slot] of SIDEBAR_ADS_TEXT_SLOTS.entries()) {
    const expiresAt = previewExpires(form.texts[index]?.expiresAt ?? '', nowMs)
    if (expiresAt !== null) manualExpires[slot] = expiresAt
  }

  return normalizeSidebarAds({
    images: form.images.map((slot) => ({ image: slot.image.trim(), url: slot.url.trim() })),
    texts: form.texts.map((slot) => ({ text: slot.text.trim(), url: slot.url.trim() })),
    manual_expires: manualExpires,
    rentable: SIDEBAR_ADS_SLOT_KEYS.filter((slot) => form.rentable[slot]),
  })
}

export interface SidebarAdsValidationResult {
  payload: SidebarAdsPayload | null
  errors: SidebarAdsFieldErrors
}

/**
 * 提交前校验并生成 PUT payload。错误按槽位字段（`image_1.url` 等）返回，
 * 页面在对应输入框下方展示，不会发出注定 400 的请求。
 */
export function validateSidebarAdsForm(
  form: SidebarAdsFormState,
  nowMs: number = Date.now(),
): SidebarAdsValidationResult {
  const errors: SidebarAdsFieldErrors = {}
  const validation = copy.pages.adminSidebarAds.validation
  const nowSeconds = Math.floor(nowMs / 1000)
  const manualExpires: Record<string, number> = {}

  const images = form.images.map((slot, index) => {
    const key = SIDEBAR_ADS_IMAGE_SLOTS[index]
    const image = slot.image.trim()
    const url = slot.url.trim()
    if (image === '') {
      if (url !== '') errors[`${key}.url`] = validation.imageUrlRequiredForLink
    } else {
      if (!isSafeAdUrl(image)) errors[`${key}.image`] = validation.imageUrlInvalid
      if (url !== '' && !isSafeAdUrl(url)) errors[`${key}.url`] = validation.urlInvalid
    }
    const expiresAt = slot.expiresAt.trim()
    if (expiresAt !== '') {
      const parsed = shanghaiInputToUnix(expiresAt)
      if (parsed === null) errors[`${key}.expiresAt`] = validation.expiresInvalid
      else if (parsed <= nowSeconds) errors[`${key}.expiresAt`] = validation.expiresPast
      else manualExpires[key] = parsed
    }
    return { image, url }
  })

  const texts = form.texts.map((slot, index) => {
    const key = SIDEBAR_ADS_TEXT_SLOTS[index]
    const value = slot.text.trim()
    const url = slot.url.trim()
    if (value === '') {
      if (url !== '') errors[`${key}.url`] = validation.textRequiredForLink
    } else {
      if (sidebarAdsTextLength(value) > SIDEBAR_ADS_MAX_TEXT_RUNES) {
        errors[`${key}.text`] = validation.textTooLong
      }
      if (url !== '' && !isSafeAdUrl(url)) errors[`${key}.url`] = validation.urlInvalid
    }
    const expiresAt = slot.expiresAt.trim()
    if (expiresAt !== '') {
      const parsed = shanghaiInputToUnix(expiresAt)
      if (parsed === null) errors[`${key}.expiresAt`] = validation.expiresInvalid
      else if (parsed <= nowSeconds) errors[`${key}.expiresAt`] = validation.expiresPast
      else manualExpires[key] = parsed
    }
    return { text: value, url }
  })

  if (Object.keys(errors).length > 0) return { payload: null, errors }

  return {
    payload: {
      images,
      texts,
      manual_expires: manualExpires,
      rentable: SIDEBAR_ADS_SLOT_KEYS.filter((slot) => form.rentable[slot]),
    },
    errors,
  }
}

export const adminSidebarAdsQuery = () =>
  queryOptions({
    queryKey: ['admin', 'sidebar-ads'],
    queryFn: async (): Promise<SidebarAds> =>
      normalizeSidebarAds(await api.get<unknown>('/sidebar-ads')),
    staleTime: 15_000,
  })

export async function saveSidebarAds(payload: SidebarAdsPayload): Promise<void> {
  await api.put<unknown>('/sidebar-ads', payload)
}
