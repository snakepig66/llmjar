/**
 * 运营后台 · 审计日志 API 与纯展示工具。
 *
 * 后端契约（router/api-router.go、controller/access_token.go、model/audit_log.go）：
 *  - GET /api/audit：AdminAuth + authz.AuditRead（默认仅 root 拥有该权限，
 *    因此页面按 root-only 保护）；分页参数 p、page_size；筛选参数 username、
 *    category（"" / login / security / operation / access_token）、token_ref、
 *    exclude_token_ref、request_id、start_timestamp、end_timestamp（Unix 秒）、
 *    success（"true" / "false"）。返回 PageInfo { page, page_size, total, items }。
 *
 * 审计行只携带安全元数据：不含请求体、响应体与明文凭据。token_ref 是令牌的
 * SHA-256 指纹（64 位小写十六进制），页面展示时再脱敏截断；筛选用完整指纹，
 * 用户输入大写时按后端要求归一化为小写。结构化 metadata（other）只作为纯文本
 * JSON 展示，不写入 innerHTML。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

import { shanghaiDayEndUnix, shanghaiDayStartUnix } from './site-ledger-api'

type UnknownRecord = Record<string, unknown>

export const AUDIT_PAGE_SIZE = 20
export const AUDIT_CATEGORIES = ['login', 'security', 'operation', 'access_token'] as const

const HEX_FINGERPRINT_RE = /^[0-9a-f]{64}$/

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as UnknownRecord)
    : {}
}

function objectOrNull(raw: unknown): UnknownRecord | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    try {
      const parsed: unknown = JSON.parse(trimmed)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as UnknownRecord)
        : null
    } catch {
      return null
    }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as UnknownRecord)
    : null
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

function bool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  if (typeof value === 'number') return value !== 0
  return fallback
}

// ---------------------------------------------------------------------------
// 数据形状
// ---------------------------------------------------------------------------

export interface AuditLogRow {
  id: number
  event_id: string
  user_id: number
  username: string
  actor_role: number
  created_at: number
  category: string
  action: string
  token_ref: string
  auth_method: string
  ip: string
  user_agent: string
  method: string
  route: string
  status: number
  success: boolean
  request_id: string
  content: string
  /** 原始 metadata，展示时用 formatAuditOther 转成纯文本 JSON。 */
  other: unknown
  /** 解析后的 metadata 对象，用于提取 op / audit_info 等字段。 */
  otherRecord: UnknownRecord | null
}

export function normalizeAuditLog(raw: unknown): AuditLogRow {
  const row = record(raw)
  const status = int(pick(row, 'status', 'Status'))
  const successRaw = pick(row, 'success', 'Success')
  const otherRaw = pick(row, 'other', 'Other')
  return {
    id: int(pick(row, 'id', 'Id', 'ID')),
    event_id: text(pick(row, 'event_id', 'EventId', 'EventID')),
    user_id: int(pick(row, 'user_id', 'UserId', 'UserID')),
    username: text(pick(row, 'username', 'Username')),
    actor_role: int(pick(row, 'actor_role', 'ActorRole')),
    created_at: int(pick(row, 'created_at', 'CreatedAt')),
    category: text(pick(row, 'category', 'Category')),
    action: text(pick(row, 'action', 'Action')),
    token_ref: text(pick(row, 'token_ref', 'TokenRef')),
    auth_method: text(pick(row, 'auth_method', 'AuthMethod')),
    ip: text(pick(row, 'ip', 'Ip', 'IP')),
    user_agent: text(pick(row, 'user_agent', 'UserAgent')),
    method: text(pick(row, 'method', 'Method')),
    route: text(pick(row, 'route', 'Route')),
    status,
    success: bool(successRaw, status > 0 ? status < 400 : false),
    request_id: text(pick(row, 'request_id', 'RequestId', 'RequestID')),
    content: text(pick(row, 'content', 'Content')),
    other: otherRaw,
    otherRecord: objectOrNull(otherRaw),
  }
}

export interface AuditLogPage {
  page: number
  page_size: number
  total: number
  items: AuditLogRow[]
}

export interface AuditFilters {
  username?: string
  category?: string
  tokenRef?: string
  excludeTokenRef?: string
  requestId?: string
  startTimestamp?: number
  endTimestamp?: number
  success?: boolean
}

export interface AuditFilterInput {
  username: string
  category: string
  requestId: string
  tokenRef: string
  excludeTokenRef: string
  startDate: string
  endDate: string
  result: 'all' | 'true' | 'false'
}

export const EMPTY_AUDIT_FILTER_INPUT: AuditFilterInput = {
  username: '',
  category: '',
  requestId: '',
  tokenRef: '',
  excludeTokenRef: '',
  startDate: '',
  endDate: '',
  result: 'all',
}

// ---------------------------------------------------------------------------
// 校验与展示工具
// ---------------------------------------------------------------------------

/** 令牌指纹：空或 64 位十六进制（小写）才合法；输入先 trim + 小写归一化。 */
export function normalizeTokenFingerprint(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isValidTokenFingerprint(value: string): boolean {
  return value === '' || HEX_FINGERPRINT_RE.test(value)
}

/** 日期闭区间（Asia/Shanghai 自然日）→ Unix 秒；开始晚于结束视为非法。 */
export function auditDateRangeToTimestamps(
  startDate: string,
  endDate: string,
): { ok: true; start?: number; end?: number } | { ok: false } {
  const start = startDate ? shanghaiDayStartUnix(startDate) : null
  const end = endDate ? shanghaiDayEndUnix(endDate) : null
  if (startDate && start === null) return { ok: false }
  if (endDate && end === null) return { ok: false }
  if (start !== null && end !== null && end < start) return { ok: false }
  return { ok: true, start: start ?? undefined, end: end ?? undefined }
}

/** 64 位指纹脱敏为前缀 + 省略号 + 后缀；空指纹返回空串。 */
export function maskTokenRef(value: string): string {
  if (!value) return ''
  if (value.length <= 12) return `${value.slice(0, 4)}…`
  return `${value.slice(0, 8)}…${value.slice(-4)}`
}

export type AuditCategoryKey = 'login' | 'security' | 'operation' | 'access_token' | 'other'

export function auditCategoryKey(category: string): AuditCategoryKey {
  if (
    category === 'login' ||
    category === 'security' ||
    category === 'operation' ||
    category === 'access_token'
  ) {
    return category
  }
  return 'other'
}

export type AuditRoleKey = 'user' | 'admin' | 'root' | 'unknown'

/** common.RoleCommonUser=1、RoleAdminUser=10、RoleRootUser=100；0/未知为 unknown。 */
export function auditRoleKey(role: number): AuditRoleKey {
  if (role >= 100) return 'root'
  if (role >= 10) return 'admin'
  if (role >= 1) return 'user'
  return 'unknown'
}

function auditInfoOf(row: AuditLogRow): UnknownRecord | null {
  return objectOrNull(row.otherRecord?.audit_info)
}

function opOf(row: AuditLogRow): UnknownRecord | null {
  return objectOrNull(row.otherRecord?.op)
}

/** 动作标识：entry.action 优先，缺失时取 other.op.action。 */
export function auditAction(row: AuditLogRow): string {
  const action = text(opOf(row)?.action)
  return row.action.trim() || action
}

/** 路由：entry.route 优先，缺失时取 other.audit_info.route/path。 */
export function auditRoute(row: AuditLogRow): string {
  const info = auditInfoOf(row)
  return row.route.trim() || text(info?.route) || text(info?.path)
}

export function auditMethod(row: AuditLogRow): string {
  return row.method.trim() || text(auditInfoOf(row)?.method)
}

export function auditStatus(row: AuditLogRow): number {
  if (row.status > 0) return row.status
  return int(auditInfoOf(row)?.status)
}

/** 失败原因代码：来自 other.op.params.failure_reason。 */
export function auditFailureReason(row: AuditLogRow): string {
  const params = objectOrNull(opOf(row)?.params)
  return text(params?.failure_reason)
}

/** 把 metadata 安全地转成纯文本 JSON（保留大整数原始值，不做 HTML 注入）。 */
export function formatAuditOther(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return ''
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2)
    } catch {
      return value
    }
  }
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}

export function hasAuditMetadata(row: AuditLogRow): boolean {
  if (Object.keys(row.otherRecord ?? {}).length > 0) return true
  return typeof row.other === 'string' && row.other.trim() !== ''
}

// ---------------------------------------------------------------------------
// 查询
// ---------------------------------------------------------------------------

export function adminAuditLogsQuery(filters: AuditFilters, page: number, pageSize: number) {
  return queryOptions({
    queryKey: [
      'admin',
      'audit',
      page,
      pageSize,
      filters.username ?? '',
      filters.category ?? '',
      filters.tokenRef ?? '',
      filters.excludeTokenRef ?? '',
      filters.requestId ?? '',
      filters.startTimestamp ?? 0,
      filters.endTimestamp ?? 0,
      filters.success ?? 'all',
    ] as const,
    queryFn: async (): Promise<AuditLogPage> => {
      const raw = await api.get<unknown>('/audit', {
        query: {
          p: page,
          page_size: pageSize,
          username: filters.username || undefined,
          category: filters.category || undefined,
          token_ref: filters.tokenRef || undefined,
          exclude_token_ref: filters.excludeTokenRef || undefined,
          request_id: filters.requestId || undefined,
          start_timestamp: filters.startTimestamp,
          end_timestamp: filters.endTimestamp,
          success:
            filters.success === undefined ? undefined : filters.success ? 'true' : 'false',
        },
      })
      const row = record(raw)
      let items: unknown[] = []
      if (Array.isArray(raw)) items = raw
      else if (Array.isArray(row.items)) items = row.items
      return {
        page: int(row.page) || page,
        page_size: int(row.page_size) || pageSize,
        total: int(row.total),
        items: items.map(normalizeAuditLog),
      }
    },
    staleTime: 5_000,
  })
}
