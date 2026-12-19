/**
 * 买家端 IP 直连 API（router/api-router.go，UserAuth + /api/user 前缀）。
 *
 * 契约（controller/direct_ip.go、model/direct_ip.go）：
 *  - GET  /api/user/direct-ip
 *        -> { config:{enabled,min_topup_cents,node_options},
 *             eligible, cumulative_topup_cents, pending, approved }
 *  - GET  /api/user/direct-ip/applications?status=&page=&page_size=
 *        -> PageInfo<DirectIPApplication>（page/page_size/total/items）
 *  - POST /api/user/direct-ip/applications { kind, address, node?, note? }
 *        -> 创建的 pending 申请
 *  - POST /api/user/direct-ip/applications/:id/cancel
 *        -> 已取消的申请
 *
 * 分页同时接受 page 与 p；前端统一发 page/page_size。响应做防御性归一化，
 * 缺字段落到安全的空值 + 空列表。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

import { centsFromRaw } from './money'
import {
  DIRECT_IP_KINDS,
  DIRECT_IP_PAGE_SIZE,
  DIRECT_IP_STATUSES,
  type DirectIPApplication,
  type DirectIPConfig,
  type DirectIPKind,
  type DirectIPPage,
  type DirectIPStatus,
  type DirectIPStatusOverview,
} from './types'

export const DIRECT_IP_QUERY_PREFIX = ['direct-ip'] as const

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

function readKind(value: unknown): DirectIPKind {
  return typeof value === 'string' && (DIRECT_IP_KINDS as readonly string[]).includes(value)
    ? (value as DirectIPKind)
    : 'ipv4'
}

function readStatus(value: unknown): DirectIPStatus {
  return typeof value === 'string' && (DIRECT_IP_STATUSES as readonly string[]).includes(value)
    ? (value as DirectIPStatus)
    : 'pending'
}

export function normalizeDirectIPConfig(raw: unknown): DirectIPConfig {
  const row = record(raw)
  return {
    enabled: row.enabled === true,
    min_topup_cents: centsFromRaw(row.min_topup_cents),
    node_options: Array.isArray(row.node_options)
      ? row.node_options.filter((value): value is string => typeof value === 'string')
      : [],
  }
}

export function normalizeDirectIPApplication(raw: unknown): DirectIPApplication {
  const row = record(raw)
  return {
    id: int(row.id),
    user_id: int(row.user_id),
    kind: readKind(row.kind),
    address: text(row.address),
    node: text(row.node),
    note: text(row.note),
    status: readStatus(row.status),
    reject_reason: text(row.reject_reason),
    reviewed_by: int(row.reviewed_by),
    reviewed_at: int(row.reviewed_at),
    created_at: int(row.created_at),
    updated_at: int(row.updated_at),
  }
}

export function normalizeDirectIPStatusOverview(raw: unknown): DirectIPStatusOverview {
  const row = record(raw)
  const pending = row.pending && typeof row.pending === 'object'
    ? normalizeDirectIPApplication(row.pending)
    : null
  const approved = row.approved && typeof row.approved === 'object'
    ? normalizeDirectIPApplication(row.approved)
    : null
  return {
    config: normalizeDirectIPConfig(row.config),
    eligible: row.eligible === true,
    cumulative_topup_cents: centsFromRaw(row.cumulative_topup_cents),
    pending,
    approved,
  }
}

function normalizePage<T>(
  raw: unknown,
  page: number,
  pageSize: number,
  normalizeItem: (item: unknown) => T,
): DirectIPPage<T> {
  const row = record(raw)
  const items = Array.isArray(row.items) ? row.items.map(normalizeItem) : []
  return {
    page: typeof row.page === 'number' ? row.page : page,
    page_size: typeof row.page_size === 'number' ? row.page_size : pageSize,
    total: typeof row.total === 'number' ? row.total : items.length,
    items,
  }
}

export const directIpStatusQuery = () =>
  queryOptions({
    queryKey: [...DIRECT_IP_QUERY_PREFIX, 'status'],
    queryFn: async (): Promise<DirectIPStatusOverview> =>
      normalizeDirectIPStatusOverview(await api.get('/user/direct-ip')),
    staleTime: 10_000,
  })

export const directIpApplicationsQuery = (
  status: DirectIPStatus | 'all',
  page = 1,
  pageSize: number = DIRECT_IP_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...DIRECT_IP_QUERY_PREFIX, 'applications', status, page, pageSize],
    queryFn: async (): Promise<DirectIPPage<DirectIPApplication>> => {
      const data = await api.get('/user/direct-ip/applications', {
        query: {
          status: status === 'all' ? undefined : status,
          page,
          page_size: pageSize,
        },
      })
      return normalizePage(data, page, pageSize, normalizeDirectIPApplication)
    },
    staleTime: 10_000,
  })

export interface DirectIPApplicationInput {
  kind: DirectIPKind
  address: string
  node: string
  note: string
}

export async function submitDirectIPApplication(
  input: DirectIPApplicationInput,
): Promise<DirectIPApplication> {
  return normalizeDirectIPApplication(await api.post('/user/direct-ip/applications', input))
}

export async function cancelDirectIPApplication(id: number): Promise<DirectIPApplication> {
  return normalizeDirectIPApplication(
    await api.post(`/user/direct-ip/applications/${encodeURIComponent(String(id))}/cancel`),
  )
}
