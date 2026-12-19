/**
 * 买家 · 广告租位 API（My Ads，/console/ads）。
 *
 * 后端契约（controller/ad_slots.go、router/api-router.go，均在 UserAuth 组）：
 *  - GET  /api/user/ad-slots                        概览 { sale, slots[6] }
 *  - GET  /api/user/ad-slots/value?days=N           图片/文字单槽总价（前端按概览里的
 *                                                   单价 × 天数用 BigInt 精确计算，不额外请求）
 *  - GET  /api/user/ad-slots/orders                  本人订单分页 { page, page_size, total, items }
 *  - POST /api/user/ad-slots/orders                  下单 { slot_key, days, 素材 }，402 表示余额不足
 *  - PUT  /api/user/ad-slots/orders/:id/materials    仅待审核订单可改素材
 *  - POST /api/user/ad-slots/orders/:id/cancel       仅待审核订单可取消并全额退款
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

import type {
  AdOrder,
  AdOrderCreatePayload,
  AdOrderMaterialsPayload,
  AdOrderStatus,
  AdPage,
  AdSlotOverview,
} from './ad-slots'

export const AD_SLOTS_QUERY_PREFIX = ['console', 'ad-slots'] as const
export const AD_ORDERS_PAGE_SIZE = 10

export const adSlotsQuery = () =>
  queryOptions({
    queryKey: [...AD_SLOTS_QUERY_PREFIX, 'overview'],
    queryFn: () => api.get<AdSlotOverview>('/user/ad-slots'),
    staleTime: 10_000,
  })

export const adOrdersQuery = (
  status: AdOrderStatus | '',
  page: number,
  pageSize: number = AD_ORDERS_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...AD_SLOTS_QUERY_PREFIX, 'orders', status, page, pageSize],
    queryFn: () =>
      api.get<AdPage<AdOrder>>('/user/ad-slots/orders', {
        query: { status: status || undefined, page, page_size: pageSize },
      }),
    staleTime: 10_000,
  })

export async function createAdOrder(payload: AdOrderCreatePayload): Promise<AdOrder> {
  return api.post<AdOrder>('/user/ad-slots/orders', payload)
}

export async function updateAdOrderMaterials(
  orderId: number,
  payload: AdOrderMaterialsPayload,
): Promise<AdOrder> {
  return api.put<AdOrder>(`/user/ad-slots/orders/${orderId}/materials`, payload)
}

export async function cancelAdOrder(orderId: number): Promise<AdOrder> {
  return api.post<AdOrder>(`/user/ad-slots/orders/${orderId}/cancel`)
}
