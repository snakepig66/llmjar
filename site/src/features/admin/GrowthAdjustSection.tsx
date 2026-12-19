/**
 * 运营后台 · 成长值调整（POST /api/growth/adjust，root-only）。
 *
 * 按用户 ID 手工增减成长值：正数增加、负数扣减，扣减后该用户的成长值不能为
 * 负（后端在同一事务里守住并返回 409）。提交前按后端规则校验用户 ID、调整值
 * 与原因长度；成功后清空表单、toast 调整后的成长值并失效 ['growth'] 查询，
 * 让用户页与配置页一起刷新。调整不会改写充值记录，也不会自动改变等级口径。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { Button, useToast } from '@/ui'
import { formatCount } from '@/features/console/format'
import { GROWTH_QUERY_PREFIX } from '@/features/growth/api'
import { GROWTH_MAX_ADJUST_REASON_RUNES } from '@/features/growth/types'
import { runeLength } from '@/features/direct-ip/validation'

import { Field, Section, TextArea, TextInput } from './components'
import { adminErrorMessage } from './errors'
import {
  emptyGrowthAdjustForm,
  submitAdminGrowthAdjust,
  validateGrowthAdjustForm,
  type GrowthAdjustErrors,
  type GrowthAdjustForm,
} from './growth-api'

const page = copy.pages.adminGrowth
const adjust = page.adjust

export function GrowthAdjustSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [form, setForm] = useState<GrowthAdjustForm>(emptyGrowthAdjustForm)
  const [errors, setErrors] = useState<GrowthAdjustErrors>({})

  const patch = (field: keyof GrowthAdjustForm, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }))
    setErrors((prev) => ({ ...prev, [field]: undefined }))
  }

  const submit = useMutation({
    mutationFn: submitAdminGrowthAdjust,
    onSuccess: async (result) => {
      setForm(emptyGrowthAdjustForm())
      setErrors({})
      toast.show({
        title: adjust.success(formatCount(result.growth)),
        tone: 'success',
      })
      await queryClient.invalidateQueries({ queryKey: GROWTH_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  return (
    <Section title={adjust.title} hint={adjust.hint}>
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          const validation = validateGrowthAdjustForm(form)
          setErrors(validation.errors)
          if (!validation.payload) return
          submit.mutate(validation.payload)
        }}
      >
        <div className="grid gap-4 md:grid-cols-2">
          <Field
            label={adjust.userId}
            htmlFor="growth-adjust-user"
            error={errors.userId}
          >
            <TextInput
              id="growth-adjust-user"
              value={form.userId}
              onChange={(event) => patch('userId', event.target.value)}
              placeholder={adjust.userIdPlaceholder}
              inputMode="numeric"
              autoComplete="off"
              invalid={Boolean(errors.userId)}
            />
          </Field>
          <Field
            label={adjust.delta}
            htmlFor="growth-adjust-delta"
            hint={adjust.deltaHint}
            error={errors.delta}
          >
            <TextInput
              id="growth-adjust-delta"
              value={form.delta}
              onChange={(event) => patch('delta', event.target.value)}
              placeholder={adjust.deltaPlaceholder}
              autoComplete="off"
              invalid={Boolean(errors.delta)}
            />
          </Field>
        </div>
        <Field
          label={adjust.reason}
          htmlFor="growth-adjust-reason"
          hint={`${adjust.reasonHint}（${runeLength(form.reason.trim())}/${GROWTH_MAX_ADJUST_REASON_RUNES}）`}
          error={errors.reason}
        >
          <TextArea
            id="growth-adjust-reason"
            value={form.reason}
            onChange={(event) => patch('reason', event.target.value)}
            placeholder={adjust.reasonPlaceholder}
            rows={3}
            invalid={Boolean(errors.reason)}
          />
        </Field>
        <Button type="submit" disabled={submit.isPending}>
          {submit.isPending ? adjust.submitting : adjust.submit}
        </Button>
      </form>
    </Section>
  )
}
