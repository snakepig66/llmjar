/**
 * 申请中心 API（router/api-router.go，UserAuth + /api/marketplace/seller 前缀）。
 *
 * 契约（controller/application.go、model/application.go）：
 *  - GET  /api/marketplace/seller/applications?type=&status=&page=&page_size=
 *        -> PageInfo<用户视图申请>（{page,page_size,total,items}，不含 user_id / reviewed_by）
 *  - POST /api/marketplace/seller/applications { type, listing_id?, model?, message }
 *        -> 创建后的用户视图申请
 *  - GET  /api/marketplace/seller/applications/:id -> 单条用户视图申请
 *
 * 分页同时接受 p 与 page；前端统一发 page/page_size。响应做防御性归一化，
 * 缺字段落到安全的空值 + 空列表。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

import {
  APPLICATION_PAGE_SIZE,
  APPLICATION_STATUSES,
  APPLICATION_TYPES,
  type Application,
  type ApplicationPage,
  type ApplicationStatus,
  type ApplicationType,
} from './types'

export const APPLICATION_QUERY_PREFIX = ['applications'] as const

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

function readType(value: unknown): ApplicationType {
  return typeof value === 'string' && (APPLICATION_TYPES as readonly string[]).includes(value)
    ? (value as ApplicationType)
    : 'certification'
}

function readStatus(value: unknown): ApplicationStatus {
  return typeof value === 'string' &&
    (APPLICATION_STATUSES as readonly string[]).includes(value)
    ? (value as ApplicationStatus)
    : 'pending'
}

export function normalizeApplication(raw: unknown): Application {
  const row = record(raw)
  return {
    id: int(row.id),
    type: readType(row.type),
    listing_id: int(row.listing_id),
    model: text(row.model),
    message: text(row.message),
    status: readStatus(row.status),
    review_note: text(row.review_note),
    reviewed_at: int(row.reviewed_at),
    created_at: int(row.created_at),
    updated_at: int(row.updated_at),
  }
}

export function normalizeApplicationPage<T>(
  raw: unknown,
  page: number,
  pageSize: number,
  normalizeItem: (item: unknown) => T,
): ApplicationPage<T> {
  const row = record(raw)
  const items = Array.isArray(row.items) ? row.items.map(normalizeItem) : []
  return {
    page: typeof row.page === 'number' ? row.page : page,
    page_size: typeof row.page_size === 'number' ? row.page_size : pageSize,
    total: typeof row.total === 'number' ? row.total : items.length,
    items,
  }
}

export const applicationListQuery = (
  type: ApplicationType | 'all',
  status: ApplicationStatus | 'all',
  page = 1,
  pageSize: number = APPLICATION_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...APPLICATION_QUERY_PREFIX, 'seller', 'applications', type, status, page, pageSize],
    queryFn: async (): Promise<ApplicationPage<Application>> => {
      const data = await api.get('/marketplace/seller/applications', {
        query: {
          type: type === 'all' ? undefined : type,
          status: status === 'all' ? undefined : status,
          page,
          page_size: pageSize,
        },
      })
      return normalizeApplicationPage(data, page, pageSize, normalizeApplication)
    },
    staleTime: 10_000,
  })

/** POST 请求体：new_model 只发 type/model/message；其余只发 type/listing_id/message。 */
export type ApplicationSubmitInput =
  | { type: 'new_model'; model: string; message: string }
  | { type: Exclude<ApplicationType, 'new_model'>; listing_id: number; message: string }

export async function submitApplication(input: ApplicationSubmitInput): Promise<Application> {
  return normalizeApplication(await api.post('/marketplace/seller/applications', input))
}
