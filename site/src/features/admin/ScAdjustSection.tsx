/**
 * 运营后台 · 管理员 SC 调整（POST /api/admin/sc/adjust）。
 *
 * 输入用户 ID、非 0 的整数 delta（正加负减）与可选原因；前端按后端范围校验，
 * 负向调整使余额不足或正向超过上限时把 409 英文原因映射为中文 toast、保留
 * 表单值；成功后 toast 并展示调整后余额。
 */

import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'

import { copy } from '@/copy'
import { Button, Notice, useToast } from '@/ui'
import {
  formatSC,
  formatSCDelta,
  type SCAdjustResult,
} from '@/features/sc/sc'

import {
  adjustSC,
  validateSCAdjustForm,
  type SCAdjustFieldErrors,
  type SCAdjustFormState,
  type SCAdjustPayload,
} from './sc-shop-api'
import {
  Field,
  Section,
  TextArea,
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'

const page = copy.pages.adminScShop
const adjustCopy = page.adjust

const EMPTY_FORM: SCAdjustFormState = { userId: '', delta: '', reason: '' }

export function ScAdjustSection() {
  const toast = useToast()
  const [form, setForm] = useState<SCAdjustFormState>(EMPTY_FORM)
  const [errors, setErrors] = useState<SCAdjustFieldErrors>({})
  const [result, setResult] = useState<SCAdjustResult | null>(null)

  const mutation = useMutation({
    mutationFn: (payload: SCAdjustPayload) => adjustSC(payload),
    onSuccess: (saved) => {
      toast.show({ title: adjustCopy.successToast, tone: 'success' })
      setResult(saved)
      setForm((current) => ({ ...current, delta: '', reason: '' }))
      setErrors({})
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function update(patch: Partial<SCAdjustFormState>) {
    setForm((current) => ({ ...current, ...patch }))
    setResult(null)
    setErrors((current) => {
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch)) {
        if (key in next) {
          delete next[key as keyof SCAdjustFieldErrors]
          changed = true
        }
      }
      return changed ? next : current
    })
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mutation.isPending) return
    const validation = validateSCAdjustForm(form)
    if (!validation.payload) {
      setErrors(validation.errors)
      return
    }
    setErrors({})
    mutation.mutate(validation.payload)
  }

  return (
    <Section title={page.sections.adjust} hint={page.sections.adjustHint}>
      <form noValidate onSubmit={handleSubmit} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={adjustCopy.userId}
            htmlFor="sc-adjust-user-id"
            hint={adjustCopy.userIdHint}
            error={errors.userId}
          >
            <TextInput
              id="sc-adjust-user-id"
              value={form.userId}
              inputMode="numeric"
              invalid={Boolean(errors.userId)}
              disabled={mutation.isPending}
              onChange={(event) => update({ userId: event.target.value })}
            />
          </Field>
          <Field
            label={adjustCopy.delta}
            htmlFor="sc-adjust-delta"
            hint={adjustCopy.deltaHint}
            error={errors.delta}
          >
            <TextInput
              id="sc-adjust-delta"
              value={form.delta}
              inputMode="numeric"
              invalid={Boolean(errors.delta)}
              disabled={mutation.isPending}
              onChange={(event) => update({ delta: event.target.value })}
            />
          </Field>
        </div>
        <Field
          label={adjustCopy.reason}
          htmlFor="sc-adjust-reason"
          hint={adjustCopy.reasonHint}
          error={errors.reason}
        >
          <TextArea
            id="sc-adjust-reason"
            rows={2}
            value={form.reason}
            invalid={Boolean(errors.reason)}
            disabled={mutation.isPending}
            onChange={(event) => update({ reason: event.target.value })}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" loading={mutation.isPending}>
            {mutation.isPending ? adjustCopy.submitting : adjustCopy.submit}
          </Button>
        </div>
      </form>

      {result ? (
        <Notice
          tone="brand"
          title={adjustCopy.resultTitle}
          className="mt-5"
        >
          {adjustCopy.result(
            result.user_id,
            formatSCDelta(result.delta),
            formatSC(result.balance),
          )}
        </Notice>
      ) : null}
    </Section>
  )
}
