/**
 * 站点账本（Site Ledger）运营后台 API 与纯换算工具。
 *
 * 后端契约（controller/site_ledger.go、router/api-router.go，整组 RootAuth）：
 *  - GET    /api/site-ledger/categories     分类列表，按 sort_order、id 升序
 *  - POST   /api/site-ledger/categories     新建 { name, sort_order? }，返回分类
 *  - PUT    /api/site-ledger/categories/:id 局部更新 { name?, sort_order? }，返回分类
 *  - DELETE /api/site-ledger/categories/:id 删除（被账目引用时 409），返回 { id }
 *  - GET    /api/site-ledger/entries        分页，筛选 category_id / keyword / from / to
 *                                           from/to 为闭区间 Unix 秒；返回 PageInfo
 *                                           { page, page_size, total, items }
 *  - POST   /api/site-ledger/entries        新建 { category_id, amount_cents, occurred_at, note? }
 *  - PUT    /api/site-ledger/entries/:id    全量替换同样四个字段（note 省略即清空）
 *  - DELETE /api/site-ledger/entries/:id    删除，返回 { id }
 *  - GET    /api/site-ledger/summary        与列表相同筛选，返回
 *                                           { total_count, total_income_cents,
 *                                             total_expense_cents, net_cents }
 *
 * 金额是带符号的整数分（int64）：正数收入、负数支出，范围 ±1_000_000_000_000
 * 分。前端输入以元计，换算全程用字符串 + BigInt，绝不经过浮点运算；展示统一
 * 复用 lib/money 的 formatYuan（1 分 = 10_000 微元）。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'
import { formatYuan } from '@/lib/money'

import { parseShanghaiDateTime } from './schemas'

type UnknownRecord = Record<string, unknown>

/** 单笔金额绝对值上限（分），与 model.SiteLedgerMaxAbsAmountCents 一致。 */
export const LEDGER_MAX_ABS_CENTS = 1_000_000_000_000n
export const LEDGER_CATEGORY_NAME_MAX_LENGTH = 100
export const LEDGER_NOTE_MAX_LENGTH = 500
export const LEDGER_ENTRIES_PAGE_SIZE = 20

const INTEGER_RE = /^[+-]?\d+$/
const YUAN_INPUT_RE = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/
const MICRO_PER_CENT = 10_000n

/** 与后端 utf8.RuneCountInString 一致，按 Unicode 码点计数（emoji 算 1 个）。 */
export function ledgerCharCount(value: string): number {
  return Array.from(value).length
}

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

// ---------------------------------------------------------------------------
// 精确金额与时间换算
// ---------------------------------------------------------------------------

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

export type LedgerAmountCheck =
  | { ok: true; cents: bigint; amountCents: number }
  | { ok: false; error: 'format' | 'zero' | 'range' }

/**
 * 校验账目金额输入：合法格式、非 0、且绝对值不超过 ±10^12 分。
 * 通过时同时返回可安全序列化为 JSON number 的 amountCents。
 */
export function checkLedgerAmount(raw: string): LedgerAmountCheck {
  const cents = yuanToCents(raw)
  if (cents === null) return { ok: false, error: 'format' }
  if (cents === 0n) return { ok: false, error: 'zero' }
  const absolute = cents < 0n ? -cents : cents
  if (absolute > LEDGER_MAX_ABS_CENTS) return { ok: false, error: 'range' }
  const amountCents = Number(cents)
  if (!Number.isSafeInteger(amountCents)) return { ok: false, error: 'range' }
  return { ok: true, cents, amountCents }
}

/** 整数分 → "¥12.00"（正数不带符号，负数带 "-"）。 */
export function formatCents(cents: bigint): string {
  return formatYuan(cents * MICRO_PER_CENT)
}

/** 整数分 → 带方向符号的展示："+¥12.00" / "-¥12.00" / "¥0"。 */
export function formatSignedCents(cents: bigint): string {
  if (cents > 0n) return `+${formatYuan(cents * MICRO_PER_CENT)}`
  return formatYuan(cents * MICRO_PER_CENT)
}

/** Asia/Shanghai 日期（YYYY-MM-DD）→ 当日 00:00:00 的 Unix 秒。 */
export function shanghaiDayStartUnix(date: string): number | null {
  if (!date) return null
  const parsed = parseShanghaiDateTime(`${date}T00:00:00`)
  return parsed ? Math.floor(parsed.getTime() / 1000) : null
}

/** Asia/Shanghai 日期（YYYY-MM-DD）→ 当日 23:59:59 的 Unix 秒（闭区间含尾）。 */
export function shanghaiDayEndUnix(date: string): number | null {
  if (!date) return null
  const parsed = parseShanghaiDateTime(`${date}T23:59:59`)
  return parsed ? Math.floor(parsed.getTime() / 1000) : null
}

const shanghaiParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/** Unix 秒 → Asia/Shanghai 的 datetime-local 输入值（含秒，YYYY-MM-DDTHH:mm:ss）。 */
export function unixToShanghaiInput(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return ''
  const parts: Record<string, string> = {}
  for (const part of shanghaiParts.formatToParts(new Date(seconds * 1000))) {
    if (part.type !== 'literal') parts[part.type] = part.value
  }
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
}

/** datetime-local 值（按 Asia/Shanghai 解析）→ 正数 Unix 秒；非法返回 null。 */
export function shanghaiInputToUnix(value: string): number | null {
  const parsed = parseShanghaiDateTime(value)
  if (!parsed) return null
  const seconds = Math.floor(parsed.getTime() / 1000)
  return seconds > 0 ? seconds : null
}

// ---------------------------------------------------------------------------
// 数据形状
// ---------------------------------------------------------------------------

export interface LedgerCategory {
  id: number
  name: string
  sort_order: number
}

export function normalizeLedgerCategory(raw: unknown): LedgerCategory {
  const row = record(raw)
  return {
    id: int(pick(row, 'id', 'Id', 'ID')),
    name: text(pick(row, 'name', 'Name')),
    sort_order: int(pick(row, 'sort_order', 'SortOrder')),
  }
}

export interface LedgerEntry {
  id: number
  category_id: number
  category_name: string
  amount_cents: bigint
  occurred_at: number
  note: string
  created_by: number
  created_at: number
  updated_at: number
}

export function normalizeLedgerEntry(raw: unknown): LedgerEntry {
  const row = record(raw)
  return {
    id: int(pick(row, 'id', 'Id', 'ID')),
    category_id: int(pick(row, 'category_id', 'CategoryId')),
    category_name: text(pick(row, 'category_name', 'CategoryName')),
    amount_cents: centsFromRaw(pick(row, 'amount_cents', 'AmountCents')),
    occurred_at: int(pick(row, 'occurred_at', 'OccurredAt')),
    note: text(pick(row, 'note', 'Note')),
    created_by: int(pick(row, 'created_by', 'CreatedBy')),
    created_at: int(pick(row, 'created_at', 'CreatedAt')),
    updated_at: int(pick(row, 'updated_at', 'UpdatedAt')),
  }
}

export interface LedgerSummary {
  total_count: number
  total_income_cents: bigint
  total_expense_cents: bigint
  net_cents: bigint
}

export function normalizeLedgerSummary(raw: unknown): LedgerSummary {
  const row = record(raw)
  return {
    total_count: int(pick(row, 'total_count', 'TotalCount')),
    total_income_cents: centsFromRaw(pick(row, 'total_income_cents', 'TotalIncomeCents')),
    total_expense_cents: centsFromRaw(pick(row, 'total_expense_cents', 'TotalExpenseCents')),
    net_cents: centsFromRaw(pick(row, 'net_cents', 'NetCents')),
  }
}

export interface LedgerEntryFilters {
  categoryId?: number
  keyword?: string
  from?: number
  to?: number
}

export interface LedgerEntryQuery extends LedgerEntryFilters {
  page: number
  pageSize: number
}

export interface LedgerEntryPage {
  page: number
  page_size: number
  total: number
  items: LedgerEntry[]
}

export interface LedgerEntryInput {
  category_id: number
  amount_cents: number
  occurred_at: number
  note: string
}

export interface LedgerCategoryInput {
  name: string
  sort_order: number
}

function filterParams(filters: LedgerEntryFilters) {
  return {
    category_id: filters.categoryId && filters.categoryId > 0 ? filters.categoryId : undefined,
    keyword: filters.keyword?.trim() || undefined,
    from: filters.from ?? undefined,
    to: filters.to ?? undefined,
  }
}

function filterKey(filters: LedgerEntryFilters) {
  return [
    filters.categoryId && filters.categoryId > 0 ? filters.categoryId : null,
    filters.keyword?.trim() || '',
    filters.from ?? null,
    filters.to ?? null,
  ] as const
}

// ---------------------------------------------------------------------------
// 查询与写操作
// ---------------------------------------------------------------------------

export const adminLedgerCategoriesQuery = () =>
  queryOptions({
    queryKey: ['admin', 'site-ledger', 'categories'] as const,
    queryFn: async (): Promise<LedgerCategory[]> => {
      const raw = await api.get<unknown>('/site-ledger/categories')
      const wrapped = record(raw)
      let rows: unknown[] = []
      if (Array.isArray(raw)) rows = raw
      else if (Array.isArray(wrapped.items)) rows = wrapped.items as unknown[]
      return rows
        .map(normalizeLedgerCategory)
        .filter((category) => category.id > 0 && category.name.trim() !== '')
    },
    staleTime: 15_000,
  })

export const adminLedgerEntriesQuery = (input: LedgerEntryQuery) => {
  const params = filterParams(input)
  return queryOptions({
    queryKey: [
      'admin',
      'site-ledger',
      'entries',
      input.page,
      input.pageSize,
      ...filterKey(input),
    ] as const,
    queryFn: async (): Promise<LedgerEntryPage> => {
      const raw = await api.get<unknown>('/site-ledger/entries', {
        // The backend accepts both `p` and `page`; `p` matches common.GetPageQuery.
        query: { p: input.page, page_size: input.pageSize, ...params },
      })
      const row = record(raw)
      let items: unknown[] = []
      if (Array.isArray(raw)) items = raw
      else if (Array.isArray(row.items)) items = row.items as unknown[]
      return {
        page: int(row.page) || input.page,
        page_size: int(row.page_size) || input.pageSize,
        total: int(row.total),
        items: items.map(normalizeLedgerEntry).filter((entry) => entry.id > 0),
      }
    },
    staleTime: 10_000,
  })
}

export const adminLedgerSummaryQuery = (filters: LedgerEntryFilters) => {
  const params = filterParams(filters)
  return queryOptions({
    queryKey: ['admin', 'site-ledger', 'summary', ...filterKey(filters)] as const,
    queryFn: async (): Promise<LedgerSummary> =>
      normalizeLedgerSummary(
        await api.get<unknown>('/site-ledger/summary', { query: params }),
      ),
    staleTime: 10_000,
  })
}

export function createLedgerCategory(input: LedgerCategoryInput): Promise<unknown> {
  return api.post<unknown>('/site-ledger/categories', input)
}

export function updateLedgerCategory(
  id: number,
  input: Partial<LedgerCategoryInput>,
): Promise<unknown> {
  return api.put<unknown>(`/site-ledger/categories/${id}`, input)
}

export function deleteLedgerCategory(id: number): Promise<unknown> {
  return api.delete<unknown>(`/site-ledger/categories/${id}`)
}

export function createLedgerEntry(input: LedgerEntryInput): Promise<unknown> {
  return api.post<unknown>('/site-ledger/entries', input)
}

export function updateLedgerEntry(id: number, input: LedgerEntryInput): Promise<unknown> {
  // PUT is a full replacement: always send all four editable fields.
  return api.put<unknown>(`/site-ledger/entries/${id}`, input)
}

export function deleteLedgerEntry(id: number): Promise<unknown> {
  return api.delete<unknown>(`/site-ledger/entries/${id}`)
}
