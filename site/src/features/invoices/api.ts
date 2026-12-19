/**
 * 买家端发票 API（router/api-router.go，UserAuth + /api/user 前缀）。
 *
 * 契约（controller/invoice.go、model/invoice.go）：
 *  - GET  /api/user/invoices
 *        -> { config:{enabled,min_amount_cents,email_required,kinds},
 *             total_topup_cents, used_cents, available_cents }
 *  - GET  /api/user/invoices/requests?status=&page=&page_size=
 *        -> PageInfo<InvoiceRequest>（page/page_size/total/items）
 *  - POST /api/user/invoices/requests { kind, amount_cents, title, tax_no?, email?, note? }
 *        -> 创建的 pending 申请
 *  - POST /api/user/invoices/requests/:id/cancel
 *        -> 已取消的申请（仅本人 pending）
 *
 * 分页同时接受 page 与 p；前端统一发 page/page_size。响应做防御性归一化，
 * 缺字段落到安全的空值 + 空列表。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

import { centsFromRaw } from './money'
import {
  INVOICE_PAGE_SIZE,
  INVOICE_STATUSES,
  type InvoiceConfig,
  type InvoiceKindConfig,
  type InvoicePage,
  type InvoiceRequest,
  type InvoiceStatus,
  type InvoiceSummary,
} from './types'

export const INVOICE_QUERY_PREFIX = ['invoices'] as const

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function int(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}

function readStatus(value: unknown): InvoiceStatus {
  return typeof value === 'string' && (INVOICE_STATUSES as readonly string[]).includes(value)
    ? (value as InvoiceStatus)
    : 'pending'
}

export function normalizeInvoiceKind(raw: unknown): InvoiceKindConfig {
  const row = record(raw)
  return {
    code: text(row.code),
    name: text(row.name),
    tax_rate_bps: int(row.tax_rate_bps),
  }
}

export function normalizeInvoiceConfig(raw: unknown): InvoiceConfig {
  const row = record(raw)
  const kinds = Array.isArray(row.kinds)
    ? row.kinds
        .map(normalizeInvoiceKind)
        .filter((kind) => kind.code !== '')
    : []
  return {
    enabled: row.enabled === true,
    min_amount_cents: centsFromRaw(row.min_amount_cents),
    email_required: row.email_required === true,
    kinds,
  }
}

export function normalizeInvoiceRequest(raw: unknown): InvoiceRequest {
  const row = record(raw)
  return {
    id: int(row.id),
    user_id: int(row.user_id),
    kind: text(row.kind),
    kind_name: text(row.kind_name),
    tax_rate_bps: int(row.tax_rate_bps),
    amount_cents: centsFromRaw(row.amount_cents),
    tax_cents: centsFromRaw(row.tax_cents),
    face_amount_cents: centsFromRaw(row.face_amount_cents),
    title: text(row.title),
    tax_no: text(row.tax_no),
    email: text(row.email),
    note: text(row.note),
    status: readStatus(row.status),
    invoice_no: text(row.invoice_no),
    reject_reason: text(row.reject_reason),
    reviewed_by: int(row.reviewed_by),
    reviewed_at: int(row.reviewed_at),
    created_at: int(row.created_at),
    updated_at: int(row.updated_at),
  }
}

export function normalizeInvoiceSummary(raw: unknown): InvoiceSummary {
  const row = record(raw)
  return {
    config: normalizeInvoiceConfig(row.config),
    total_topup_cents: centsFromRaw(row.total_topup_cents),
    used_cents: centsFromRaw(row.used_cents),
    available_cents: centsFromRaw(row.available_cents),
  }
}

function normalizePage<T>(
  raw: unknown,
  page: number,
  pageSize: number,
  normalizeItem: (item: unknown) => T,
): InvoicePage<T> {
  const row = record(raw)
  const items = Array.isArray(row.items) ? row.items.map(normalizeItem) : []
  return {
    page: typeof row.page === 'number' ? row.page : page,
    page_size: typeof row.page_size === 'number' ? row.page_size : pageSize,
    total: typeof row.total === 'number' ? row.total : items.length,
    items,
  }
}

export const invoiceSummaryQuery = () =>
  queryOptions({
    queryKey: [...INVOICE_QUERY_PREFIX, 'summary'],
    queryFn: async (): Promise<InvoiceSummary> =>
      normalizeInvoiceSummary(await api.get('/user/invoices')),
    staleTime: 10_000,
  })

export const invoiceRequestsQuery = (
  status: InvoiceStatus | 'all',
  page = 1,
  pageSize: number = INVOICE_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...INVOICE_QUERY_PREFIX, 'requests', status, page, pageSize],
    queryFn: async (): Promise<InvoicePage<InvoiceRequest>> => {
      const data = await api.get('/user/invoices/requests', {
        query: {
          status: status === 'all' ? undefined : status,
          page,
          page_size: pageSize,
        },
      })
      return normalizePage(data, page, pageSize, normalizeInvoiceRequest)
    },
    staleTime: 10_000,
  })

export interface InvoiceRequestInput {
  kind: string
  amount_cents: number
  title: string
  tax_no: string
  email: string
  note: string
}

export async function submitInvoiceRequest(input: InvoiceRequestInput): Promise<InvoiceRequest> {
  return normalizeInvoiceRequest(await api.post('/user/invoices/requests', input))
}

export async function cancelInvoiceRequest(id: number): Promise<InvoiceRequest> {
  return normalizeInvoiceRequest(
    await api.post(`/user/invoices/requests/${encodeURIComponent(String(id))}/cancel`),
  )
}
