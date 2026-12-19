/**
 * 运营后台 · 广告租位（/console/ops/ad-slots，root-only）。
 *
 * 数据来自 GET /api/admin/ad-slots/status?days=N（sale + 6 槽位占用 + 窗口统计）
 * 与订单审核列表；本页组合经营概览、槽位占用、销售配置与订单审核抽屉。
 * 路由层 requireRootRole 拦截普通管理员。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import { PageHeader, Segmented, Stat, Tag } from '@/ui'
import {
  adSlotReasonTone,
  adSlotTitle,
  type AdSlotOrderSummary,
  type AdSlotView,
} from '@/features/ads/ad-slots'
import { formatCount } from '@/features/console/format'

import {
  AD_SLOT_STATS_WINDOWS,
  adminAdSlotsStatusQuery,
  type AdOrderAdminView,
} from './ad-slots-api'
import { AdOrderReviewDrawer } from './AdOrderReviewDrawer'
import { AdSlotsConfigSection } from './AdSlotsConfigSection'
import { AdSlotsOrdersSection } from './AdSlotsOrdersSection'
import {
  ErrorBlock,
  PageSkeleton,
  Section,
} from './components'

const page = copy.pages.adminAdSlots

const windowLabels: Record<number, string> = {
  7: page.window.options.d7,
  14: page.window.options.d14,
  30: page.window.options.d30,
}

const windowOptions = AD_SLOT_STATS_WINDOWS.map((days) => ({
  value: String(days),
  label: windowLabels[days] ?? page.window.options.d14,
}))

function slotStatusLabel(slot: AdSlotView): string {
  if (slot.available) return page.slots.available
  if (slot.reason === 'occupied') return page.slots.occupied
  if (slot.reason === 'pending') return page.slots.pending
  if (slot.reason === 'sale_disabled') return page.slots.saleDisabled
  return page.slots.notRentable
}

function slotOwner(summary: AdSlotOrderSummary): string {
  if (summary.username?.trim()) {
    return page.slots.owner(summary.username.trim(), summary.user_id ?? 0)
  }
  return page.slots.unknownOwner(summary.user_id ?? 0)
}

export function AdSlotsPage() {
  const [windowDays, setWindowDays] = useState('14')
  const [reviewOrder, setReviewOrder] = useState<AdOrderAdminView | null>(null)
  const status = useQuery(adminAdSlotsStatusQuery(Number(windowDays)))
  const data = status.data
  const stats = data?.stats ?? null

  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />

      {status.isPending ? (
        <PageSkeleton rows={6} />
      ) : status.isError ? (
        <ErrorBlock error={status.error} onRetry={() => void status.refetch()} />
      ) : data ? (
        <div className="space-y-6">
          <Section
            title={page.sections.overview}
            hint={
              stats
                ? page.stats.windowHint(
                    formatDateTime(stats.window_start),
                    formatDateTime(stats.window_end),
                  )
                : undefined
            }
            action={
              <Segmented
                size="sm"
                options={windowOptions}
                value={windowDays}
                onChange={setWindowDays}
                ariaLabel={page.window.aria}
              />
            }
          >
            {stats ? (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                <section className="glass p-4">
                  <Stat
                    label={page.stats.newOrders}
                    value={formatCount(stats.new_orders)}
                  />
                </section>
                <section className="glass p-4">
                  <Stat
                    label={page.stats.income}
                    value={formatYuan(stats.income_total_micro)}
                    hint={page.stats.incomeHint}
                  />
                </section>
                <section className="glass p-4">
                  <Stat
                    label={page.stats.activeOrders}
                    value={formatCount(stats.active_orders)}
                  />
                </section>
                <section className="glass p-4">
                  <Stat
                    label={page.stats.pendingOrders}
                    value={formatCount(stats.pending_orders)}
                  />
                </section>
                <section className="glass p-4">
                  <Stat
                    label={page.stats.impressions}
                    value={formatCount(stats.impressions)}
                  />
                </section>
                <section className="glass p-4">
                  <Stat
                    label={page.stats.clicks}
                    value={formatCount(stats.clicks)}
                  />
                </section>
              </div>
            ) : null}
          </Section>

          <Section title={page.sections.slots}>
            <div
              className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
              aria-label={page.slots.aria}
            >
              {data.slots.map((slot) => (
                <article
                  key={slot.slot_key}
                  className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface/60 p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-body font-semibold text-ink">
                        {adSlotTitle(slot.slot_key)}
                      </h3>
                      <p className="mt-0.5 text-caption text-ink-3">
                        {slot.rentable ? page.slots.rentable : page.slots.notRentable}
                        {' · '}
                        {page.slots.dailyPrice(formatYuan(slot.price_per_day_micro))}
                      </p>
                    </div>
                    <Tag tone={adSlotReasonTone(slot.available, slot.reason)} dot>
                      {slotStatusLabel(slot)}
                    </Tag>
                  </div>
                  <div className="space-y-1.5 text-meta leading-5 text-ink-3">
                    {slot.active_order ? (
                      <p>
                        <span className="font-medium text-ink-2">
                          {page.slots.activeOrder(slot.active_order.id)}
                        </span>{' '}
                        · {slotOwner(slot.active_order)} ·{' '}
                        {page.slots.orderMeta(
                          slot.active_order.days,
                          formatYuan(slot.active_order.total_micro),
                          formatDateTime(slot.active_order.expires_at),
                        )}
                      </p>
                    ) : (
                      <p>{page.slots.noActive}</p>
                    )}
                    {slot.pending_order ? (
                      <p>
                        <span className="font-medium text-ink-2">
                          {page.slots.pendingOrder(slot.pending_order.id)}
                        </span>{' '}
                        · {slotOwner(slot.pending_order)} ·{' '}
                        {page.slots.pendingMeta(
                          slot.pending_order.days,
                          formatYuan(slot.pending_order.total_micro),
                        )}
                      </p>
                    ) : (
                      <p>{page.slots.noPending}</p>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </Section>

          <AdSlotsConfigSection sale={data.sale} />
          <AdSlotsOrdersSection onReview={setReviewOrder} />
        </div>
      ) : null}

      {reviewOrder ? (
        <AdOrderReviewDrawer
          key={reviewOrder.id}
          order={reviewOrder}
          onClose={() => setReviewOrder(null)}
        />
      ) : null}
    </div>
  )
}
