/**
 * 买家控制台 · 租用广告位抽屉。
 *
 * 选择可租槽位、填写天数与该槽位类型的素材；总价用概览返回的日价 × 天数
 * 以 BigInt 精确计算（与后端 AdSlotTotalMicro 同口径），提交前按后端规则校验，
 * 成功后刷新槽位、订单与钱包。402 insufficient_balance 给出充值入口。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { Drawer, SaveBar, Select, useToast } from '@/ui'
import { Field, Notice, TextInput } from '@/features/console/components/form'

import {
  adSlotTitle,
  previewAdTotal,
  validateAdOrderForm,
  type AdOrderFieldErrors,
  type AdOrderFormState,
  type AdSlotKey,
  type AdSlotOverview,
} from './ad-slots'
import { AD_SLOTS_QUERY_PREFIX, createAdOrder } from './ad-slots-api'
import { adErrorMessage, isInsufficientBalanceError } from './errors'
import { AdCreativeFields } from './AdCreativeFields'

const page = copy.pages.consoleAds
const order = page.order

export interface AdOrderDrawerProps {
  overview: AdSlotOverview
  initialSlotKey: AdSlotKey
  onClose: () => void
  onCreated: () => void
}

export function AdOrderDrawer(props: AdOrderDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const availableSlots = props.overview.slots.filter((slot) => slot.available)
  const [form, setForm] = useState<AdOrderFormState>(() => {
    const slot =
      availableSlots.find((item) => item.slot_key === props.initialSlotKey) ??
      availableSlots[0] ??
      null
    return {
      slotKey: slot?.slot_key ?? '',
      days: String(props.overview.sale.min_days),
      imageUrl: '',
      targetUrl: '',
      text: '',
    }
  })
  const [errors, setErrors] = useState<AdOrderFieldErrors>({})
  const [submitError, setSubmitError] = useState<unknown>(null)

  const selectedSlot = props.overview.slots.find((slot) => slot.slot_key === form.slotKey)
  const totalPreview = previewAdTotal(props.overview, form)
  const slotOptions = availableSlots.map((slot) => ({
    value: slot.slot_key,
    label: `${adSlotTitle(slot.slot_key)} · ${page.slot.dailyPrice(formatYuan(slot.price_per_day_micro))}`,
  }))

  const create = useMutation({
    mutationFn: createAdOrder,
    onSuccess: async () => {
      toast.show({ title: page.toast.created, tone: 'success' })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: AD_SLOTS_QUERY_PREFIX }),
        queryClient.invalidateQueries({ queryKey: ['console', 'wallet'] }),
      ])
      props.onCreated()
    },
    onError: (error) => {
      setSubmitError(error)
      toast.show({ title: adErrorMessage(error), tone: 'error' })
    },
  })

  const insufficient = submitError !== null && isInsufficientBalanceError(submitError)
  const submitMessage = submitError !== null ? adErrorMessage(submitError) : ''

  function updateForm(patch: Partial<AdOrderFormState>) {
    setForm((current) => ({ ...current, ...patch }))
    setErrors({})
    setSubmitError(null)
  }

  function close() {
    if (!create.isPending) props.onClose()
  }

  function handleSubmit() {
    if (create.isPending || availableSlots.length === 0) return
    const result = validateAdOrderForm(props.overview, form)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setSubmitError(null)
    create.mutate(result.payload)
  }

  return (
    <Drawer
      open
      onOpenChange={(next) => {
        if (!next) close()
      }}
      title={order.title}
      description={order.lead}
      width="md"
      footer={
        <SaveBar
          dirty
          saving={create.isPending}
          onSave={handleSubmit}
          onCancel={close}
          saveLabel={order.submit}
          savingLabel={order.submitting}
          saveDisabled={availableSlots.length === 0}
          hint={order.submitHint}
        />
      }
    >
      <div className="space-y-5">
        {submitError !== null ? (
          insufficient ? (
            <Notice tone="warning" title={submitMessage}>
              <p>{order.insufficientBody}</p>
              <Link
                to="/console/wallet"
                onClick={close}
                className="mt-2 inline-flex text-meta font-medium text-brand-ink underline-offset-4 hover:underline"
              >
                {order.goWallet}
              </Link>
            </Notice>
          ) : (
            <Notice tone="warning" title={submitMessage}>
              {copy.common.retryHint}
            </Notice>
          )
        ) : null}

        {availableSlots.length === 0 ? (
          <Notice tone="neutral" title={order.slotEmpty}>
            {order.slotHint}
          </Notice>
        ) : (
          <>
            <Select
              id="ad-order-slot"
              label={order.slot}
              hint={order.slotHint}
              error={errors.slotKey}
              value={form.slotKey}
              options={slotOptions}
              disabled={create.isPending}
              onChange={(event) => updateForm({ slotKey: event.target.value })}
            />
            <Field
              label={order.days}
              htmlFor="ad-order-days"
              hint={order.daysHint(props.overview.sale.min_days, props.overview.sale.max_days)}
              error={errors.days}
            >
              <TextInput
                id="ad-order-days"
                value={form.days}
                inputMode="numeric"
                invalid={Boolean(errors.days)}
                disabled={create.isPending}
                onChange={(event) => updateForm({ days: event.target.value })}
              />
            </Field>
            {selectedSlot ? (
              <AdCreativeFields
                kind={selectedSlot.kind}
                value={form}
                errors={errors}
                idPrefix="ad-order"
                disabled={create.isPending}
                onChange={(next) =>
                  updateForm({
                    imageUrl: next.imageUrl,
                    targetUrl: next.targetUrl,
                    text: next.text,
                  })
                }
              />
            ) : null}
            <div className="glass-inset px-4 py-3" aria-live="polite">
              <div className="text-caption text-ink-3">{order.total}</div>
              <div className="mt-1 text-title font-semibold tabular-nums text-ink">
                {totalPreview ? formatYuan(totalPreview.totalMicro) : '—'}
              </div>
              <div className="mt-1 text-meta leading-5 text-ink-3">
                {totalPreview
                  ? order.totalHint(
                      totalPreview.days,
                      formatYuan(totalPreview.dailyMicro),
                    )
                  : order.totalPending}
              </div>
            </div>
          </>
        )}
      </div>
    </Drawer>
  )
}
