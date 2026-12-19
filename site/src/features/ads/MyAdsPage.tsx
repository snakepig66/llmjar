/**
 * 买家控制台 · 我的广告（/console/ads）。
 *
 * 登录保护由父级 /console 布局承担。顶部展示销售配置与 6 个广告位（可租状态、
 * 日价、投放中/待审核订单摘要），下方是本人订单的状态筛选与分页列表；下单、
 * 修改待审核素材、取消退款分别在抽屉/确认弹窗中完成，成功后刷新槽位、订单与钱包。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { ConfirmDialog, PageHeader, useToast } from '@/ui'
import {
  ErrorBlock,
  PageSkeleton,
  Section,
} from '@/features/console/components/DataState'
import { Notice } from '@/features/console/components/form'

import {
  AD_ORDERS_PAGE_SIZE,
  AD_SLOTS_QUERY_PREFIX,
  adOrdersQuery,
  adSlotsQuery,
  cancelAdOrder,
} from './ad-slots-api'
import type { AdOrder, AdOrderStatus, AdSlotKey } from './ad-slots'
import { AdMaterialsDrawer } from './AdMaterialsDrawer'
import { AdOrderDrawer } from './AdOrderDrawer'
import { AdOrdersPanel } from './AdOrdersPanel'
import { AdSlotBoard } from './AdSlotBoard'
import { adErrorMessage } from './errors'

const page = copy.pages.consoleAds

export function MyAdsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()

  const [status, setStatus] = useState<AdOrderStatus | 'all'>('all')
  const [pageNo, setPageNo] = useState(1)
  const [rentSlot, setRentSlot] = useState<AdSlotKey | null>(null)
  const [editTarget, setEditTarget] = useState<AdOrder | null>(null)
  const [cancelTarget, setCancelTarget] = useState<AdOrder | null>(null)

  const overview = useQuery(adSlotsQuery())
  const orders = useQuery(
    adOrdersQuery(status === 'all' ? '' : status, pageNo, AD_ORDERS_PAGE_SIZE),
  )

  const cancel = useMutation({
    mutationFn: (orderId: number) => cancelAdOrder(orderId),
    onSuccess: async () => {
      toast.show({ title: page.cancel.toast, tone: 'success' })
      setCancelTarget(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: AD_SLOTS_QUERY_PREFIX }),
        queryClient.invalidateQueries({ queryKey: ['console', 'wallet'] }),
      ])
    },
    onError: (error) => {
      toast.show({ title: adErrorMessage(error), tone: 'error' })
      setCancelTarget(null)
      void queryClient.invalidateQueries({ queryKey: AD_SLOTS_QUERY_PREFIX })
    },
  })

  function changeStatus(next: AdOrderStatus | 'all') {
    setStatus(next)
    setPageNo(1)
  }

  function handleCreated() {
    setRentSlot(null)
    setStatus('all')
    setPageNo(1)
  }

  function confirmCancel() {
    if (cancel.isPending || !cancelTarget) return
    cancel.mutate(cancelTarget.id)
  }

  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />

      {overview.isPending ? (
        <PageSkeleton />
      ) : overview.isError ? (
        <ErrorBlock
          error={overview.error}
          message={adErrorMessage(overview.error)}
          onRetry={() => void overview.refetch()}
        />
      ) : overview.data ? (
        <div className="space-y-6">
          {!overview.data.sale.enabled ? (
            <Notice tone="warning" title={page.saleDisabled.title}>
              {page.saleDisabled.body}
            </Notice>
          ) : null}
          <Section title={page.sections.slots} hint={page.sections.slotsHint}>
            {overview.data.sale.enabled ? (
              <p className="mb-4 text-meta leading-5 text-ink-3">
                {page.saleSummary(
                  formatYuan(overview.data.sale.image_price_micro_per_day),
                  formatYuan(overview.data.sale.text_price_micro_per_day),
                  overview.data.sale.min_days,
                  overview.data.sale.max_days,
                )}
              </p>
            ) : null}
            <AdSlotBoard
              slots={overview.data.slots}
              disabled={!overview.data.sale.enabled}
              onRent={(slotKey) => setRentSlot(slotKey)}
            />
          </Section>
          <AdOrdersPanel
            orders={orders.data?.items ?? []}
            total={orders.data?.total ?? 0}
            pageNo={pageNo}
            pageSize={AD_ORDERS_PAGE_SIZE}
            status={status}
            pending={orders.isPending}
            error={orders.error}
            onRetry={() => void orders.refetch()}
            onStatusChange={changeStatus}
            onPageChange={setPageNo}
            onEdit={(order) => setEditTarget(order)}
            onCancel={(order) => setCancelTarget(order)}
          />
        </div>
      ) : null}

      {rentSlot && overview.data ? (
        <AdOrderDrawer
          overview={overview.data}
          initialSlotKey={rentSlot}
          onClose={() => setRentSlot(null)}
          onCreated={handleCreated}
        />
      ) : null}

      {editTarget ? (
        <AdMaterialsDrawer
          order={editTarget}
          onClose={() => setEditTarget(null)}
        />
      ) : null}

      <ConfirmDialog
        open={cancelTarget !== null}
        title={cancelTarget ? page.cancel.title(cancelTarget.id) : ''}
        description={
          cancelTarget ? page.cancel.description(formatYuan(cancelTarget.total_micro)) : ''
        }
        confirmLabel={page.cancel.confirm}
        loading={cancel.isPending}
        onConfirm={confirmCancel}
        onClose={() => {
          if (!cancel.isPending) setCancelTarget(null)
        }}
      />
    </div>
  )
}
