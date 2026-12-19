/**
 * 运营后台 · 广告租位销售配置。
 *
 * 读取 GET /api/admin/ad-slots/status 返回的 sale，按元编辑日价、按整数编辑
 * 最少/最多天数；保存 PUT /api/admin/ad-slots/config，提交前按后端规则校验。
 * 保存成功后用响应里的 sale 重置基线，并刷新状态/订单相关查询。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { SaveBar, Switch, useToast } from '@/ui'
import type { AdSlotSaleConfig } from '@/features/ads/ad-slots'

import {
  ADMIN_AD_SLOTS_QUERY_PREFIX,
  adSlotsConfigFromSale,
  adSlotsSaleSignature,
  saveAdSlotsConfig,
  validateAdSlotsConfigForm,
  type AdSlotsConfigErrors,
  type AdSlotsConfigForm,
} from './ad-slots-api'
import {
  Field,
  Section,
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'

const page = copy.pages.adminAdSlots
const config = page.config

export function AdSlotsConfigSection(props: { sale: AdSlotSaleConfig }) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const initial = adSlotsConfigFromSale(props.sale)
  const [form, setForm] = useState<AdSlotsConfigForm>(initial)
  const [baseline, setBaseline] = useState<AdSlotsConfigForm>(initial)
  const [errors, setErrors] = useState<AdSlotsConfigErrors>({})
  const signature = adSlotsSaleSignature(props.sale)

  // 只有 sale 内容变化（首次加载、保存后服务端值变化、其他运营修改）才重置
  // 表单；切换统计窗口只是重新拉取同样的 sale，不会冲掉正在编辑的内容。
  useEffect(() => {
    const next = adSlotsConfigFromSale(props.sale)
    setForm(next)
    setBaseline(next)
    setErrors({})
  }, [signature])

  const save = useMutation({
    mutationFn: saveAdSlotsConfig,
    onSuccess: async (saved) => {
      const next = adSlotsConfigFromSale(saved)
      setForm(next)
      setBaseline(next)
      setErrors({})
      toast.show({ title: config.saved, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: ADMIN_AD_SLOTS_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function update(patch: Partial<AdSlotsConfigForm>) {
    setForm((current) => ({ ...current, ...patch }))
  }

  function clearError(key: keyof AdSlotsConfigErrors) {
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function handleReset() {
    if (save.isPending) return
    setForm(baseline)
    setErrors({})
  }

  function handleSave() {
    if (save.isPending) return
    const result = validateAdSlotsConfigForm(form)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    save.mutate(result.payload)
  }

  const dirty = JSON.stringify(form) !== JSON.stringify(baseline)

  return (
    <Section title={page.sections.config}>
      <div className="space-y-5">
        <Switch
          checked={form.enabled}
          disabled={save.isPending}
          label={config.enabled}
          description={config.enabledHint}
          onCheckedChange={(enabled) => update({ enabled })}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={config.imagePrice}
            htmlFor="ad-slots-image-price"
            hint={config.imagePriceHint}
            error={errors.imagePrice}
          >
            <TextInput
              id="ad-slots-image-price"
              value={form.imagePrice}
              inputMode="decimal"
              placeholder="0"
              invalid={Boolean(errors.imagePrice)}
              disabled={save.isPending}
              onChange={(event) => {
                update({ imagePrice: event.target.value })
                clearError('imagePrice')
              }}
            />
          </Field>
          <Field
            label={config.textPrice}
            htmlFor="ad-slots-text-price"
            hint={config.textPriceHint}
            error={errors.textPrice}
          >
            <TextInput
              id="ad-slots-text-price"
              value={form.textPrice}
              inputMode="decimal"
              placeholder="0"
              invalid={Boolean(errors.textPrice)}
              disabled={save.isPending}
              onChange={(event) => {
                update({ textPrice: event.target.value })
                clearError('textPrice')
              }}
            />
          </Field>
          <Field
            label={config.minDays}
            htmlFor="ad-slots-min-days"
            hint={config.minDaysHint}
            error={errors.minDays}
          >
            <TextInput
              id="ad-slots-min-days"
              value={form.minDays}
              inputMode="numeric"
              invalid={Boolean(errors.minDays)}
              disabled={save.isPending}
              onChange={(event) => {
                update({ minDays: event.target.value })
                clearError('minDays')
              }}
            />
          </Field>
          <Field
            label={config.maxDays}
            htmlFor="ad-slots-max-days"
            hint={config.maxDaysHint}
            error={errors.maxDays}
          >
            <TextInput
              id="ad-slots-max-days"
              value={form.maxDays}
              inputMode="numeric"
              invalid={Boolean(errors.maxDays)}
              disabled={save.isPending}
              onChange={(event) => {
                update({ maxDays: event.target.value })
                clearError('maxDays')
              }}
            />
          </Field>
        </div>
      </div>
      <SaveBar
        className="mt-5"
        dirty={dirty}
        saving={save.isPending}
        onSave={handleSave}
        onCancel={handleReset}
        saveLabel={config.save}
      />
    </Section>
  )
}
