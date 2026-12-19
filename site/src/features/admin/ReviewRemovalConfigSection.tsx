/**
 * 运营后台 · 差评移除配置（GET/PUT /api/channel-review/config）。
 *
 * 成本（SC，0 关闭）与差评评分上限（星，0..5，默认 3）两项均为整数；保存前按
 * 后端规则校验，成功后用响应重置基线、toast 并失效 ['channel-review'] 查询，
 * 让卖家端移除入口与运营配置保持一致。卖家只能移除自己渠道上可见且评分不高于
 * 阈值的差评，每移除一条实际扣除 sc_remove_bad_cost SC。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { SaveBar, useToast } from '@/ui'

import {
  CHANNEL_REVIEW_QUERY_PREFIX,
  channelReviewAdminConfigQuery,
  reviewRemovalConfigFormFromConfig,
  saveChannelReviewConfig,
  validateReviewRemovalConfigForm,
  type ReviewRemovalConfigFieldErrors,
  type ReviewRemovalConfigFormState,
} from './review-removal-config-api'
import { ErrorBlock, Field, Section, TableSkeleton, TextInput } from './components'
import { adminErrorMessage } from './errors'

const configCopy = copy.pages.adminReviews.removalConfig

function formSignature(form: ReviewRemovalConfigFormState): string {
  return `${form.cost}|${form.threshold}`
}

export function ReviewRemovalConfigSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const configQuery = useQuery(channelReviewAdminConfigQuery())
  const config = configQuery.data
  const signature = config
    ? formSignature(reviewRemovalConfigFormFromConfig(config))
    : ''

  const [form, setForm] = useState<ReviewRemovalConfigFormState | null>(null)
  const [baseline, setBaseline] = useState<ReviewRemovalConfigFormState | null>(null)
  const [errors, setErrors] = useState<ReviewRemovalConfigFieldErrors>({})

  useEffect(() => {
    if (!config) return
    const next = reviewRemovalConfigFormFromConfig(config)
    setForm(next)
    setBaseline(next)
    setErrors({})
  }, [signature])

  const save = useMutation({
    mutationFn: saveChannelReviewConfig,
    onSuccess: async (saved) => {
      const next = reviewRemovalConfigFormFromConfig(saved)
      setForm(next)
      setBaseline(next)
      setErrors({})
      toast.show({ title: configCopy.saved, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: CHANNEL_REVIEW_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function update(patch: Partial<ReviewRemovalConfigFormState>) {
    setForm((current) => (current ? { ...current, ...patch } : current))
    setErrors((current) => {
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch)) {
        if (key in next) {
          delete next[key as keyof ReviewRemovalConfigFieldErrors]
          changed = true
        }
      }
      return changed ? next : current
    })
  }

  function handleReset() {
    if (save.isPending || !baseline) return
    setForm(baseline)
    setErrors({})
  }

  function handleSave() {
    if (save.isPending || !form) return
    const result = validateReviewRemovalConfigForm(form)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    save.mutate(result.payload)
  }

  let body
  if (configQuery.isPending || (configQuery.isSuccess && !form)) {
    body = <TableSkeleton rows={2} columns={2} />
  } else if (configQuery.isError) {
    body = (
      <ErrorBlock
        error={configQuery.error}
        onRetry={() => void configQuery.refetch()}
      />
    )
  } else if (form) {
    const dirty =
      baseline !== null && JSON.stringify(form) !== JSON.stringify(baseline)
    const preview = validateReviewRemovalConfigForm(form).payload
    body = (
      <>
        <p className="mb-4 max-w-3xl text-meta leading-5 text-ink-3">
          {configCopy.description}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={configCopy.cost}
            htmlFor="channel-review-removal-cost"
            hint={configCopy.costHint}
            error={errors.cost}
          >
            <TextInput
              id="channel-review-removal-cost"
              value={form.cost}
              inputMode="numeric"
              invalid={Boolean(errors.cost)}
              disabled={save.isPending}
              onChange={(event) => update({ cost: event.target.value })}
            />
          </Field>
          <Field
            label={configCopy.threshold}
            htmlFor="channel-review-removal-threshold"
            hint={configCopy.thresholdHint}
            error={errors.threshold}
          >
            <TextInput
              id="channel-review-removal-threshold"
              value={form.threshold}
              inputMode="numeric"
              invalid={Boolean(errors.threshold)}
              disabled={save.isPending}
              onChange={(event) => update({ threshold: event.target.value })}
            />
          </Field>
        </div>
        {preview ? (
          <p className="mt-4 text-meta leading-5 text-ink-3">
            {configCopy.summary(preview.sc_remove_bad_cost, preview.bad_rating_threshold)}
          </p>
        ) : null}
        <SaveBar
          className="mt-5"
          dirty={dirty}
          saving={save.isPending}
          onSave={handleSave}
          onCancel={handleReset}
          saveLabel={configCopy.save}
        />
      </>
    )
  }

  return (
    <Section title={configCopy.section} hint={configCopy.hint}>
      {body}
    </Section>
  )
}
