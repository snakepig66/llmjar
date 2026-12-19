/**
 * SC 账户、SC 商店与我的订单 API。
 *
 * 后端契约（controller/sc.go、router/api-router.go，UserAuth）：
 *  - GET  /api/user/sc                     { balance, ledger_count }
 *  - GET  /api/user/sc/ledger?page=&page_size=   PageInfo<SCLedger>
 *  - GET  /api/user/sc-shop                { balance, items[enabled] }
 *  - POST /api/user/sc-shop/purchase       { item_id, quantity } -> { order, balance }
 *  - GET  /api/user/sc-shop/orders?status=&page=&page_size=  PageInfo<SCOrder>
 *
 * 分页信封统一为 { page, page_size, total, items }；异常响应落到安全的空列表。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

import {
  SC_LEDGER_PAGE_SIZE,
  SC_ORDERS_PAGE_SIZE,
  type SCAccount,
  type SCLedgerEntry,
  type SCOrder,
  type SCOrderStatus,
  type SCPage,
  type SCPurchaseInput,
  type SCPurchaseResult,
  type SCShopOverview,
} from './sc'

export const SC_QUERY_PREFIX = ['sc'] as const

function normalizePage<T>(
  raw: SCPage<T> | null | undefined,
  page: number,
  pageSize: number,
): SCPage<T> {
  return {
    page: typeof raw?.page === 'number' ? raw.page : page,
    page_size: typeof raw?.page_size === 'number' ? raw.page_size : pageSize,
    total: typeof raw?.total === 'number' ? raw.total : 0,
    items: Array.isArray(raw?.items) ? raw.items : [],
  }
}

export const scAccountQuery = () =>
  queryOptions({
    queryKey: [...SC_QUERY_PREFIX, 'account'],
    queryFn: async (): Promise<SCAccount> => {
      const data = await api.get<SCAccount>('/user/sc')
      return {
        balance: typeof data?.balance === 'number' ? data.balance : 0,
        ledger_count: typeof data?.ledger_count === 'number' ? data.ledger_count : 0,
      }
    },
    staleTime: 10_000,
  })

export const scShopQuery = () =>
  queryOptions({
    queryKey: [...SC_QUERY_PREFIX, 'shop'],
    queryFn: async (): Promise<SCShopOverview> => {
      const data = await api.get<SCShopOverview>('/user/sc-shop')
      return {
        balance: typeof data?.balance === 'number' ? data.balance : 0,
        items: Array.isArray(data?.items) ? data.items : [],
      }
    },
    staleTime: 10_000,
  })

export const scLedgerQuery = (page = 1, pageSize: number = SC_LEDGER_PAGE_SIZE) =>
  queryOptions({
    queryKey: [...SC_QUERY_PREFIX, 'ledger', page, pageSize],
    queryFn: async (): Promise<SCPage<SCLedgerEntry>> => {
      const data = await api.get<SCPage<SCLedgerEntry>>('/user/sc/ledger', {
        query: { page, page_size: pageSize },
      })
      return normalizePage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

export const scOrdersQuery = (
  status: SCOrderStatus | '',
  page = 1,
  pageSize: number = SC_ORDERS_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...SC_QUERY_PREFIX, 'orders', status, page, pageSize],
    queryFn: async (): Promise<SCPage<SCOrder>> => {
      const data = await api.get<SCPage<SCOrder>>('/user/sc-shop/orders', {
        query: { status: status || undefined, page, page_size: pageSize },
      })
      return normalizePage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

export async function purchaseSCShopItem(input: SCPurchaseInput): Promise<SCPurchaseResult> {
  return api.post<SCPurchaseResult>('/user/sc-shop/purchase', input)
}
