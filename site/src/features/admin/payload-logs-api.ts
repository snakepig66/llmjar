import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

export interface PayloadLogRow {
  timestamp: number
  request_id: string
  method: string
  path: string
  status: number
  user_id: number
  username: string
  token_id: number
  token_name: string
  channel_id: number
  channel_name: string
  model: string
}

export interface PayloadLogDetail extends PayloadLogRow {
  request_body: string
  request_truncated?: boolean
  response_body: string
  response_truncated?: boolean
}

export interface PayloadLogFilters {
  date: string
  username?: string
  token_name?: string
  model_name?: string
  q?: string
  page?: number
  page_size?: number
}

export interface PayloadLogPage {
  items: PayloadLogRow[]
  total: number
  page: number
  page_size: number
}

export const payloadLogsQuery = (filters: PayloadLogFilters) =>
  queryOptions({
    queryKey: ['admin', 'payload-logs', filters],
    queryFn: () =>
      api.get<PayloadLogPage>('/log/payload/list', {
        query: {
          date: filters.date,
          username: filters.username?.trim() || undefined,
          token_name: filters.token_name?.trim() || undefined,
          model_name: filters.model_name?.trim() || undefined,
          q: filters.q?.trim() || undefined,
          page: filters.page ?? 1,
          page_size: filters.page_size ?? 50,
        },
      }),
    staleTime: 10_000,
  })

export const payloadLogDetailQuery = (requestId: string) =>
  queryOptions({
    queryKey: ['admin', 'payload-log-detail', requestId],
    enabled: Boolean(requestId),
    retry: false,
    queryFn: () => api.get<PayloadLogDetail | null>('/log/payload', { query: { request_id: requestId } }),
  })
