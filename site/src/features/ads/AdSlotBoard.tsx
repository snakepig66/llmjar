/**
 * 买家控制台 · 六个广告位卡片。
 *
 * 展示每个槽位的可租状态、日价与当前投放中/待审核订单摘要；只有可租且销售
 * 启用的槽位能打开下单抽屉。非本人的用户信息不会出现在买家的槽位摘要里。
 */

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import { Button, Tag } from '@/ui'

import {
  adKindLabel,
  adSlotReasonLabel,
  adSlotReasonTone,
  adSlotTitle,
  type AdSlotKey,
  type AdSlotView,
} from './ad-slots'

const page = copy.pages.consoleAds
const slotCopy = page.slot

export interface AdSlotBoardProps {
  slots: AdSlotView[]
  disabled?: boolean
  onRent: (slotKey: AdSlotKey) => void
}

export function AdSlotBoard(props: AdSlotBoardProps) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {props.slots.map((slot) => {
        const title = adSlotTitle(slot.slot_key)
        const active = slot.active_order
        const pending = slot.pending_order
        return (
          <article
            key={slot.slot_key}
            className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface/60 p-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-body font-semibold text-ink">{title}</h3>
                <p className="mt-0.5 text-caption text-ink-3">{adKindLabel(slot.kind)}</p>
              </div>
              <Tag tone={adSlotReasonTone(slot.available, slot.reason)} dot>
                {adSlotReasonLabel(slot.available, slot.reason)}
              </Tag>
            </div>

            <p className="text-meta tabular-nums text-ink-2">
              {slotCopy.dailyPrice(formatYuan(slot.price_per_day_micro))}
            </p>

            <div className="space-y-1 text-meta leading-5 text-ink-3">
              {active ? (
                <p>
                  <span className="font-medium text-ink-2">
                    {slotCopy.activeOrder(active.id)}
                  </span>{' '}
                  · {slotCopy.summary(active.days, formatYuan(active.total_micro))}
                  {active.expires_at > 0
                    ? ` · ${slotCopy.expiresAt(formatDateTime(active.expires_at))}`
                    : ''}
                </p>
              ) : null}
              {pending ? (
                <p>
                  <span className="font-medium text-ink-2">
                    {slotCopy.pendingOrder(pending.id)}
                  </span>{' '}
                  · {slotCopy.summary(pending.days, formatYuan(pending.total_micro))}
                </p>
              ) : null}
            </div>

            <div className="mt-auto pt-1">
              <Button
                variant="secondary"
                size="sm"
                disabled={props.disabled || !slot.available}
                onClick={() => props.onRent(slot.slot_key)}
              >
                {slotCopy.rentLabel(title)}
              </Button>
            </div>
          </article>
        )
      })}
    </div>
  )
}
