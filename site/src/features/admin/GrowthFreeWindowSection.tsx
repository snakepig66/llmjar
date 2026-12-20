/**
 * 运营后台 · 每周免费模型窗口（GET/PUT /api/growth/free-window，root-only）。
 *
 * 配置窗口时长、等级门槛与免费模型清单：时长 1–168 小时、门槛 0–99 级、开启时
 * 至少一个模型（最多 100 个，空行与重复项会被忽略）。关闭后用户无法开启，进行中
 * 的窗口也会立即失效；已免费结算的请求不会重新计费。窗口按用户每周只能开启一次，
 * 误开时可按用户 ID 重置本周窗口，已免费结算的部分不会回补额度。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Button, Switch, useToast } from '@/ui'
import { GROWTH_QUERY_PREFIX } from '@/features/growth/api'

import {
  ErrorBlock,
  Field,
  Section,
  TableSkeleton,
  TextArea,
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'
import {
  growthFreeWindowFormFromConfig,
  growthFreeWindowQuery,
  growthFreeWindowSignature,
  parseFreeWindowModels,
  resetAdminGrowthFreeWindow,
  saveAdminGrowthFreeWindow,
  validateGrowthFreeWindowForm,
  type GrowthFreeWindowErrors,
  type GrowthFreeWindowForm,
} from './growth-api'

const page = copy.pages.adminGrowth
const freeWindow = page.freeWindow
const reset = freeWindow.reset

const USER_ID_RE = /^\d+$/

export function GrowthFreeWindowSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const configQuery = useQuery(growthFreeWindowQuery())
  const config = configQuery.data
  const signature = config ? growthFreeWindowSignature(config) : ''

  const [form, setForm] = useState<GrowthFreeWindowForm | null>(null)
  const [errors, setErrors] = useState<GrowthFreeWindowErrors>({})

  const [resetUserId, setResetUserId] = useState('')
  const [resetError, setResetError] = useState<string | null>(null)

  useEffect(() => {
    if (!config) return
    setForm(growthFreeWindowFormFromConfig(config))
    setErrors({})
  }, [signature])

  const save = useMutation({
    mutationFn: saveAdminGrowthFreeWindow,
    onSuccess: (saved) => {
      setForm(growthFreeWindowFormFromConfig(saved))
      setErrors({})
      toast.show({ title: freeWindow.saved, tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: GROWTH_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const clear = useMutation({
    mutationFn: resetAdminGrowthFreeWindow,
    onSuccess: (_data, userId) => {
      setResetUserId('')
      setResetError(null)
      toast.show({ title: reset.done(userId), tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: GROWTH_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const patch = <K extends keyof GrowthFreeWindowForm>(
    field: K,
    value: GrowthFreeWindowForm[K],
  ) => {
    setForm((prev) => (prev ? { ...prev, [field]: value } : prev))
    setErrors((prev) => ({ ...prev, [field]: undefined }))
  }

  let body
  if (configQuery.isPending || !form) {
    body = <TableSkeleton rows={2} columns={2} />
  } else if (configQuery.isError) {
    body = (
      <ErrorBlock
        error={configQuery.error}
        onRetry={() => void configQuery.refetch()}
      />
    )
  } else {
    const modelCount = parseFreeWindowModels(form.models).length
    body = (
      <div className="space-y-6">
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            const validation = validateGrowthFreeWindowForm(form)
            setErrors(validation.errors)
            if (!validation.payload) return
            save.mutate(validation.payload)
          }}
        >
          <Switch
            checked={form.enabled}
            onCheckedChange={(checked) => patch('enabled', checked)}
            label={freeWindow.fields.enabled}
            description={freeWindow.enabledHint}
          />

          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label={freeWindow.fields.renewPrice}
              htmlFor="growth-free-window-renew-price"
              hint={freeWindow.renewPriceHint}
              error={errors.renewPrice}
            >
              <TextInput
                id="growth-free-window-renew-price"
                invalid={Boolean(errors.renewPrice)}
                inputMode="numeric"
                mono
                value={form.renewPrice}
                onChange={(event) => patch('renewPrice', event.target.value)}
              />
            </Field>
            <Field
              label={freeWindow.fields.renewMaxHours}
              htmlFor="growth-free-window-renew-max"
              hint={freeWindow.renewMaxHoursHint}
              error={errors.renewMaxHours}
            >
              <TextInput
                id="growth-free-window-renew-max"
                invalid={Boolean(errors.renewMaxHours)}
                inputMode="numeric"
                mono
                value={form.renewMaxHours}
                onChange={(event) => patch('renewMaxHours', event.target.value)}
              />
            </Field>
            <Field
              label={freeWindow.fields.hours}
              htmlFor="growth-free-window-hours"
              hint={freeWindow.hoursHint}
              error={errors.hours}
            >
              <TextInput
                id="growth-free-window-hours"
                invalid={Boolean(errors.hours)}
                inputMode="numeric"
                mono
                value={form.hours}
                onChange={(event) => patch('hours', event.target.value)}
              />
            </Field>
            <Field
              label={freeWindow.fields.minTier}
              htmlFor="growth-free-window-min-tier"
              hint={freeWindow.minTierHint}
              error={errors.minTier}
            >
              <TextInput
                id="growth-free-window-min-tier"
                invalid={Boolean(errors.minTier)}
                inputMode="numeric"
                mono
                value={form.minTier}
                onChange={(event) => patch('minTier', event.target.value)}
              />
            </Field>
          </div>

          <Field
            label={freeWindow.fields.models}
            htmlFor="growth-free-window-models"
            hint={freeWindow.modelsHint}
            error={errors.models}
          >
            <TextArea
              id="growth-free-window-models"
              invalid={Boolean(errors.models)}
              rows={6}
              spellCheck={false}
              value={form.models}
              onChange={(event) => patch('models', event.target.value)}
            />
          </Field>
          <p className="text-caption tabular-nums text-ink-3">
            {freeWindow.modelsCount(modelCount)}
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={save.isPending} type="submit">
              {save.isPending ? freeWindow.saving : freeWindow.save}
            </Button>
          </div>
        </form>

        <form
          className="space-y-4 border-t border-line pt-6"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            const text = resetUserId.trim()
            const parsed = USER_ID_RE.test(text) ? Number(text) : null
            if (parsed === null || !Number.isSafeInteger(parsed) || parsed < 1) {
              setResetError(reset.validation.userId)
              return
            }
            setResetError(null)
            clear.mutate(parsed)
          }}
        >
          <div>
            <p className="text-body font-medium text-ink">{reset.title}</p>
            <p className="mt-1 text-meta leading-5 text-ink-3">{reset.hint}</p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <Field
              label={reset.userId}
              htmlFor="growth-free-window-reset-user"
              error={resetError}
              className="min-w-[12rem]"
            >
              <TextInput
                id="growth-free-window-reset-user"
                invalid={Boolean(resetError)}
                inputMode="numeric"
                mono
                value={resetUserId}
                onChange={(event) => {
                  setResetUserId(event.target.value)
                  setResetError(null)
                }}
              />
            </Field>
            <Button disabled={clear.isPending} type="submit" variant="secondary">
              {clear.isPending ? reset.submitting : reset.submit}
            </Button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <Section title={freeWindow.title} hint={freeWindow.hint}>
      {body}
    </Section>
  )
}
