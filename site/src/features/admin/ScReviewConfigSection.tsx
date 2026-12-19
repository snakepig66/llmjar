/**
 * 运营后台 · 评价奖励配置（GET/PUT /api/growth/review-config）。
 *
 * 两个数值均为 0..1,000,000 的整数；每日每渠道奖励次数与单条奖励 SC 都大于 0
 * 时评价奖励才生效。表单先按后端规则校验，保存成功后 toast、重置基线并刷新。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { SaveBar, useToast } from '@/ui'

import {
  REVIEW_REWARD_CONFIG_QUERY_KEY,
  reviewRewardConfigFormFromConfig,
  reviewRewardConfigQuery,
  saveReviewRewardConfig,
  validateReviewRewardConfigForm,
  type ReviewRewardConfigFieldErrors,
  type ReviewRewardConfigFormState,
} from './sc-shop-api'
import {
  ErrorBlock,
  Field,
  Section,
  TableSkeleton,
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'
import type { ReviewRewardConfig } from '@/features/sc/sc'

const page = copy.pages.adminScShop
const configCopy = page.reviewConfig

function configSignature(config: ReviewRewardConfig): string {
  return `${config.daily_reviews_per_channel}|${config.sc_review_reward}`
}

export function ScReviewConfigSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const configQuery = useQuery(reviewRewardConfigQuery())
  const config = configQuery.data
  const signature = config ? configSignature(config) : ''

  const [form, setForm] = useState<ReviewRewardConfigFormState | null>(null)
  const [baseline, setBaseline] = useState<ReviewRewardConfigFormState | null>(null)
  const [errors, setErrors] = useState<ReviewRewardConfigFieldErrors>({})

  useEffect(() => {
    if (!config) return
    const next = reviewRewardConfigFormFromConfig(config)
    setForm(next)
    setBaseline(next)
    setErrors({})
  }, [signature])

  const save = useMutation({
    mutationFn: saveReviewRewardConfig,
    onSuccess: async (saved) => {
      const next = reviewRewardConfigFormFromConfig(saved)
      setForm(next)
      setBaseline(next)
      setErrors({})
      toast.show({ title: configCopy.saved, tone: 'success' })
      await queryClient.invalidateQueries({
        queryKey: REVIEW_REWARD_CONFIG_QUERY_KEY,
      })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function update(patch: Partial<ReviewRewardConfigFormState>) {
    setForm((current) => (current ? { ...current, ...patch } : current))
    setErrors((current) => {
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch)) {
        if (key in next) {
          delete next[key as keyof ReviewRewardConfigFieldErrors]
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
    const result = validateReviewRewardConfigForm(form)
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
    body = (
      <>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={configCopy.daily}
            htmlFor="sc-review-daily"
            hint={configCopy.dailyHint}
            error={errors.daily}
          >
            <TextInput
              id="sc-review-daily"
              value={form.daily}
              inputMode="numeric"
              invalid={Boolean(errors.daily)}
              disabled={save.isPending}
              onChange={(event) => update({ daily: event.target.value })}
            />
          </Field>
          <Field
            label={configCopy.reward}
            htmlFor="sc-review-reward"
            hint={configCopy.rewardHint}
            error={errors.reward}
          >
            <TextInput
              id="sc-review-reward"
              value={form.reward}
              inputMode="numeric"
              invalid={Boolean(errors.reward)}
              disabled={save.isPending}
              onChange={(event) => update({ reward: event.target.value })}
            />
          </Field>
        </div>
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
    <Section
      title={page.sections.reviewConfig}
      hint={page.sections.reviewConfigHint}
    >
      {body}
    </Section>
  )
}
