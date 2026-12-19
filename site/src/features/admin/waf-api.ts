/**
 * 运营后台 · WAF 封禁台账 API、表单模型与校验。
 *
 * 后端契约（controller/waf.go、model/waf.go、middleware/waf.go，整组 RootAuth）：
 *  - GET  /api/admin/waf/config
 *         -> { enabled, default_ban_minutes }（默认 {false, 60}）
 *  - PUT  /api/admin/waf/config { enabled, default_ban_minutes }
 *  - GET  /api/admin/waf/bans?status=&keyword=&page=&page_size=
 *         -> PageInfo<{ id, ip, reason, minutes, expires_at, created_by,
 *                       created_at, lifted_at, lifted_by, status }>
 *         status 为计算字段：active | lifted | expired；空表示全部。
 *  - POST /api/admin/waf/bans { ip, minutes?, reason }（minutes 省略时用配置默认值）
 *  - POST /api/admin/waf/bans/:id/lift
 *
 * 该功能只维护本地封禁台账，不调用也不同步 Cloudflare 等外部防火墙；
 * 开启后中间件对命中封禁的 /api 与 /v1 请求返回 403。
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import type { TagTone } from '@/ui'

export const ADMIN_WAF_QUERY_PREFIX = ['waf', 'admin'] as const
export const WAF_PAGE_SIZE = 10
export const WAF_DEFAULT_BAN_MINUTES = 60
export const WAF_MIN_BAN_MINUTES = 1
export const WAF_MAX_BAN_MINUTES = 43200
export const WAF_MAX_REASON_RUNES = 255

export const WAF_BAN_STATUSES = ['active', 'lifted', 'expired'] as const

export type WafBanStatus = (typeof WAF_BAN_STATUSES)[number]

export interface WafConfig {
  enabled: boolean
  default_ban_minutes: number
}

/** model.IpBan 的响应形状；status 由后端按 lifted_at / expires_at 计算。 */
export interface WafBan {
  id: number
  ip: string
  reason: string
  minutes: number
  expires_at: number
  created_by: number
  created_at: number
  lifted_at: number
  lifted_by: number
  status: WafBanStatus
}

/** 分页信封 { page, page_size, total, items }。 */
export interface WafBanPage {
  page: number
  page_size: number
  total: number
  items: WafBan[]
}

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

function numberField(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function normalizeWafConfig(raw: unknown): WafConfig {
  const row = record(raw)
  const minutes = numberField(row.default_ban_minutes, WAF_DEFAULT_BAN_MINUTES)
  return {
    enabled: row.enabled === true,
    default_ban_minutes: Math.trunc(minutes),
  }
}

function resolveBanStatus(
  rawStatus: unknown,
  liftedAt: number,
  expiresAt: number,
  now: number,
): WafBanStatus {
  if (WAF_BAN_STATUSES.includes(rawStatus as WafBanStatus)) {
    return rawStatus as WafBanStatus
  }
  if (liftedAt > 0) return 'lifted'
  if (expiresAt <= now) return 'expired'
  return 'active'
}

export function normalizeWafBan(raw: unknown, now = Math.floor(Date.now() / 1000)): WafBan {
  const row = record(raw)
  const liftedAt = numberField(row.lifted_at)
  const expiresAt = numberField(row.expires_at)
  return {
    id: numberField(row.id),
    ip: stringField(row.ip),
    reason: stringField(row.reason),
    minutes: numberField(row.minutes),
    expires_at: expiresAt,
    created_by: numberField(row.created_by),
    created_at: numberField(row.created_at),
    lifted_at: liftedAt,
    lifted_by: numberField(row.lifted_by),
    status: resolveBanStatus(row.status, liftedAt, expiresAt, now),
  }
}

function normalizeWafBanPage(
  raw: unknown,
  page: number,
  pageSize: number,
): WafBanPage {
  const row = record(raw)
  const items = Array.isArray(row.items) ? row.items.map((item) => normalizeWafBan(item)) : []
  return {
    page: numberField(row.page, page),
    page_size: numberField(row.page_size, pageSize),
    total: numberField(row.total, items.length),
    items,
  }
}

export const adminWafConfigQuery = () =>
  queryOptions({
    queryKey: [...ADMIN_WAF_QUERY_PREFIX, 'config'],
    queryFn: async (): Promise<WafConfig> =>
      normalizeWafConfig(await api.get('/admin/waf/config')),
    staleTime: 10_000,
  })

export const adminWafBansQuery = (
  status: WafBanStatus | 'all',
  keyword: string,
  page = 1,
  pageSize: number = WAF_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...ADMIN_WAF_QUERY_PREFIX, 'bans', status, keyword, page, pageSize],
    queryFn: async (): Promise<WafBanPage> => {
      const data = await api.get('/admin/waf/bans', {
        query: {
          status: status === 'all' ? undefined : status,
          keyword: keyword || undefined,
          page,
          page_size: pageSize,
        },
      })
      return normalizeWafBanPage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

export interface AdminWafConfigPayload {
  enabled: boolean
  default_ban_minutes: number
}

export async function saveAdminWafConfig(input: AdminWafConfigPayload): Promise<WafConfig> {
  return normalizeWafConfig(await api.put('/admin/waf/config', input))
}

export interface CreateWafBanPayload {
  ip: string
  minutes?: number
  reason: string
}

export async function createAdminWafBan(input: CreateWafBanPayload): Promise<WafBan> {
  return normalizeWafBan(await api.post('/admin/waf/bans', input))
}

export async function liftAdminWafBan(id: number): Promise<WafBan> {
  return normalizeWafBan(
    await api.post(`/admin/waf/bans/${encodeURIComponent(String(id))}/lift`),
  )
}

export interface WafStatusMeta {
  label: string
  tone: TagTone
}

export function wafStatusMeta(status: WafBanStatus): WafStatusMeta {
  const labels = copy.pages.adminWaf.bans.statuses
  switch (status) {
    case 'active':
      return { label: labels.active, tone: 'danger' }
    case 'lifted':
      return { label: labels.lifted, tone: 'success' }
    case 'expired':
    default:
      return { label: labels.expired, tone: 'neutral' }
  }
}

/* -------------------------------------------------------------------------- */
/* 表单校验                                                                    */
/* -------------------------------------------------------------------------- */

/** 与后端 utf8.RuneCountInString 一致，按 Unicode 码点计数（emoji 算 1 个）。 */
export function runeLength(value: string): number {
  return Array.from(value).length
}

function isIPv4(raw: string): boolean {
  if (raw === '' || /\s/.test(raw) || raw.includes(':')) return false
  return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(
    raw,
  )
}

function isIPv6(raw: string): boolean {
  if (raw === '' || /[\s%/[\]]/.test(raw)) return false
  if (!raw.includes(':')) return false

  const halves = raw.split('::')
  if (halves.length > 2) return false

  const expand = (part: string, allowEmpty: boolean): string[] | null => {
    if (part === '') return allowEmpty ? [] : null
    const tokens = part.split(':')
    const groups: string[] = []
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index] ?? ''
      const last = index === tokens.length - 1
      if (last && token.includes('.')) {
        if (!isIPv4(token)) return null
        groups.push('v4', 'v4')
      } else if (/^[0-9a-fA-F]{1,4}$/.test(token)) {
        groups.push(token)
      } else {
        return null
      }
    }
    return groups
  }

  if (halves.length === 1) {
    const groups = expand(halves[0] ?? '', false)
    return groups !== null && groups.length === 8
  }
  const left = expand(halves[0] ?? '', true)
  const right = expand(halves[1] ?? '', true)
  if (!left || !right) return false
  return left.length + right.length <= 7
}

/**
 * 与后端 net.ParseIP 对齐：仅接受纯 IPv4 或 IPv6（含 :: 压缩、IPv4 内嵌），
 * 拒绝空白、CIDR、端口、协议前缀、区域标识与方括号。
 */
export function isValidWafIp(raw: string): boolean {
  return isIPv4(raw) || isIPv6(raw)
}

type MinutesParse =
  | { value: number; code: null }
  | { value: null; code: 'format' | 'range' }

function parseMinutesInput(raw: string): MinutesParse {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return { value: null, code: 'format' }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value)) return { value: null, code: 'format' }
  if (value < WAF_MIN_BAN_MINUTES || value > WAF_MAX_BAN_MINUTES) {
    return { value: null, code: 'range' }
  }
  return { value, code: null }
}

export interface WafConfigFormState {
  enabled: boolean
  defaultMinutes: string
}

export type WafConfigFieldErrors = Partial<Record<'defaultMinutes', string>>

export interface WafConfigValidation {
  payload: AdminWafConfigPayload | null
  errors: WafConfigFieldErrors
}

export function wafConfigFormFromConfig(config: WafConfig): WafConfigFormState {
  return {
    enabled: config.enabled,
    defaultMinutes: String(config.default_ban_minutes),
  }
}

/** 只用于判断服务端配置是否变化；任一字段变化都重置表单基线。 */
export function wafConfigSignature(config: WafConfig): string {
  return `${config.enabled}|${config.default_ban_minutes}`
}

/** 表单校验并生成 PUT payload；规则与后端 waf 配置校验一一对应。 */
export function validateWafConfigForm(form: WafConfigFormState): WafConfigValidation {
  const validation = copy.pages.adminWaf.config.validation
  const errors: WafConfigFieldErrors = {}

  const minutes = parseMinutesInput(form.defaultMinutes)
  if (minutes.code === 'format') errors.defaultMinutes = validation.minutesFormat
  else if (minutes.code === 'range') errors.defaultMinutes = validation.minutesRange

  if (Object.keys(errors).length > 0 || minutes.value === null) {
    return { payload: null, errors }
  }
  return {
    payload: { enabled: form.enabled, default_ban_minutes: minutes.value },
    errors: {},
  }
}

export interface WafBanFormState {
  ip: string
  minutes: string
  reason: string
}

export type WafBanField = keyof WafBanFormState

export type WafBanFieldErrors = Partial<Record<WafBanField, string>>

export interface WafBanValidation {
  payload: CreateWafBanPayload | null
  errors: WafBanFieldErrors
}

/**
 * 校验新建封禁表单并生成 POST payload。
 * IP 不 trim（任何空白都非法）；minutes 留空则不提交，由后端使用配置默认值；
 * reason trim 后 1..255 个字符。
 */
export function validateWafBanForm(form: WafBanFormState): WafBanValidation {
  const validation = copy.pages.adminWaf.bans.createDialog.validation
  const errors: WafBanFieldErrors = {}

  if (form.ip.trim() === '') {
    errors.ip = validation.ipRequired
  } else if (!isValidWafIp(form.ip)) {
    errors.ip = validation.ipInvalid
  }

  let minutes: number | undefined
  if (form.minutes.trim() !== '') {
    const parsed = parseMinutesInput(form.minutes)
    if (parsed.code === 'format') errors.minutes = validation.minutesFormat
    else if (parsed.code === 'range') errors.minutes = validation.minutesRange
    else minutes = parsed.value ?? undefined
  }

  const reason = form.reason.trim()
  if (reason === '') errors.reason = validation.reasonRequired
  else if (runeLength(reason) > WAF_MAX_REASON_RUNES) errors.reason = validation.reasonTooLong

  if (Object.keys(errors).length > 0) return { payload: null, errors }

  return {
    payload: {
      ip: form.ip,
      ...(minutes === undefined ? {} : { minutes }),
      reason,
    },
    errors: {},
  }
}
