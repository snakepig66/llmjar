/**
 * 运营后台 · 申请审核 API（RootAuth + /api/marketplace/admin 前缀）。
 *
 * 契约（controller/application.go、model/application.go）：
 *  - GET  /api/marketplace/admin/applications?type=&status=&page=&page_size=
 *        -> PageInfo<申请 + user_id/username/reviewed_by>
 *  - POST /api/marketplace/admin/applications/:id/approve { note? }
 *  - POST /api/marketplace/admin/applications/:id/reject { note? }
 *
 * 审批只记录状态、审核备注与审核人/时间，不会自动改动渠道或模型状态。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'
import {
  APPLICATION_QUERY_PREFIX,
  normalizeApplication,
  normalizeApplicationPage,
} from '@/features/applications/api'
import {
  APPLICATION_PAGE_SIZE,
  type AdminApplication,
  type ApplicationPage,
  type ApplicationStatusFilter,
  type ApplicationTypeFilter,
} from '@/features/applications/types'

export const ADMIN_APPLICATION_PAGE_SIZE = APPLICATION_PAGE_SIZE

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

function int(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}

export function normalizeAdminApplication(raw: unknown): AdminApplication {
  const row = record(raw)
  const username = row.username
  return {
    ...normalizeApplication(raw),
    user_id: int(row.user_id),
    username: typeof username === 'string' ? username : '',
    reviewed_by: int(row.reviewed_by),
  }
}

export const adminApplicationListQuery = (
  type: ApplicationTypeFilter,
  status: ApplicationStatusFilter,
  page = 1,
  pageSize: number = ADMIN_APPLICATION_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...APPLICATION_QUERY_PREFIX, 'admin', 'applications', type, status, page, pageSize],
    queryFn: async (): Promise<ApplicationPage<AdminApplication>> => {
      const data = await api.get('/marketplace/admin/applications', {
        query: {
          type: type === 'all' ? undefined : type,
          status: status === 'all' ? undefined : status,
          page,
          page_size: pageSize,
        },
      })
      return normalizeApplicationPage(data, page, pageSize, normalizeAdminApplication)
    },
    staleTime: 10_000,
  })

export async function approveAdminApplication(
  id: number,
  note: string,
): Promise<AdminApplication> {
  return normalizeAdminApplication(
    await api.post(
      `/marketplace/admin/applications/${encodeURIComponent(String(id))}/approve`,
      { note },
    ),
  )
}

export async function rejectAdminApplication(
  id: number,
  note: string,
): Promise<AdminApplication> {
  return normalizeAdminApplication(
    await api.post(
      `/marketplace/admin/applications/${encodeURIComponent(String(id))}/reject`,
      { note },
    ),
  )
}
