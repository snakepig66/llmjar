/**
 * 买家控制台 · 提交开票申请。
 *
 * 仅在功能开启、已配置发票类型、可开票额度为正且达到最低开票金额时可提交；
 * 不满足条件时整个表单禁用（原因在上方额度区展示）。发票类型决定税率，表单
 * 实时预览税额与价税合计（与后端同样的 bigint 半值进位口径）；提交成功后
 * toast、重置表单、失效全部 ['invoices'] 查询并让申请列表回到全部/第一页。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { Button, useToast } from '@/ui'
import { TextArea } from '@/features/admin/components'
import { Section } from '@/features/console/components/DataState'
import { Field, Select, TextInput } from '@/features/console/components/form'
import { runeLength } from '@/features/direct-ip/validation'

import {
  INVOICE_QUERY_PREFIX,
  submitInvoiceRequest,
  type InvoiceRequestInput,
} from '../api'
import { invoiceErrorMessage } from '../errors'
import {
  centsToYuanInput,
  formatCents,
  formatTaxRatePercent,
  invoiceTaxCents,
  yuanToCents,
} from '../money'
import type { InvoiceConfig, InvoiceSummary } from '../types'
import {
  invoiceApplyBlock,
  validateInvoiceRequestForm,
  type InvoiceRequestField,
  type InvoiceRequestFieldErrors,
  type InvoiceRequestFormState,
} from '../validation'

const page = copy.pages.consoleInvoices
const formCopy = page.form
const previewCopy = formCopy.preview

function initialForm(config: InvoiceConfig): InvoiceRequestFormState {
  return {
    kind: config.kinds[0]?.code ?? '',
    amountYuan: '',
    title: '',
    taxNo: '',
    email: '',
    note: '',
  }
}

export interface InvoiceRequestFormSectionProps {
  summary: InvoiceSummary
  /** 提交成功后通知页面把申请列表切回全部并回到第一页。 */
  onSubmitted?: () => void
}

export function InvoiceRequestFormSection(props: InvoiceRequestFormSectionProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const summary = props.summary
  const config = summary.config
  const canApply = invoiceApplyBlock(summary) === null

  const [form, setForm] = useState<InvoiceRequestFormState>(() => initialForm(config))
  const [errors, setErrors] = useState<InvoiceRequestFieldErrors>({})

  const mutation = useMutation({
    mutationFn: (input: InvoiceRequestInput) => submitInvoiceRequest(input),
    onSuccess: async () => {
      toast.show({ title: formCopy.success, tone: 'success' })
      setForm(initialForm(config))
      setErrors({})
      await queryClient.invalidateQueries({ queryKey: INVOICE_QUERY_PREFIX })
      props.onSubmitted?.()
    },
    onError: (error) => {
      toast.show({ title: invoiceErrorMessage(error), tone: 'error' })
      if (error instanceof ApiError && error.status === 400) {
        void queryClient.invalidateQueries({ queryKey: INVOICE_QUERY_PREFIX })
      }
    },
  })

  function clearErrors(keys: InvoiceRequestField[]) {
    setErrors((current) => {
      if (!keys.some((key) => key in current)) return current
      const next = { ...current }
      for (const key of keys) delete next[key]
      return next
    })
  }

  function update<K extends InvoiceRequestField>(
    key: K,
    value: InvoiceRequestFormState[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }))
    clearErrors([key])
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mutation.isPending || !canApply) return
    const result = validateInvoiceRequestForm(form, config, summary.available_cents)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    mutation.mutate(result.payload)
  }

  const activeKind =
    config.kinds.find((item) => item.code === form.kind) ?? config.kinds[0]
  const parsedAmount = yuanToCents(form.amountYuan)
  const previewAmount = parsedAmount !== null && parsedAmount > 0n ? parsedAmount : null
  const previewTax =
    previewAmount !== null && activeKind
      ? invoiceTaxCents(previewAmount, activeKind.tax_rate_bps)
      : null
  const previewFace =
    previewAmount !== null && previewTax !== null
      ? previewAmount + previewTax
      : null

  const disabled = !canApply || mutation.isPending
  const emailLabel = config.email_required ? formCopy.emailRequired : formCopy.emailOptional

  return (
    <Section title={formCopy.title} hint={formCopy.hint}>
      <form onSubmit={handleSubmit} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={formCopy.kind}
            htmlFor="invoice-kind"
            hint={formCopy.kindHint}
            error={errors.kind}
          >
            <Select
              id="invoice-kind"
              value={activeKind?.code ?? ''}
              disabled={disabled}
              onChange={(event) => update('kind', event.target.value)}
            >
              {config.kinds.map((kind) => (
                <option key={kind.code} value={kind.code}>
                  {formCopy.kindOption(kind.name, formatTaxRatePercent(kind.tax_rate_bps))}
                </option>
              ))}
            </Select>
          </Field>

          <div className="min-w-0">
            <Field
              label={formCopy.amount}
              htmlFor="invoice-amount"
              hint={formCopy.amountHint(
                formatCents(config.min_amount_cents),
                formatCents(summary.available_cents),
              )}
              error={errors.amountYuan}
            >
              <TextInput
                id="invoice-amount"
                value={form.amountYuan}
                inputMode="decimal"
                placeholder={formCopy.amountPlaceholder}
                autoComplete="off"
                invalid={Boolean(errors.amountYuan)}
                disabled={disabled}
                onChange={(event) => update('amountYuan', event.target.value)}
              />
            </Field>
            <div className="mt-1.5">
              <Button
                type="button"
                variant="link"
                size="sm"
                disabled={disabled || summary.available_cents <= 0n}
                onClick={() =>
                  update('amountYuan', centsToYuanInput(summary.available_cents))
                }
              >
                {formCopy.useAll}
              </Button>
            </div>
          </div>

          <Field
            label={formCopy.titleLabel}
            htmlFor="invoice-title"
            hint={formCopy.titleHint}
            error={errors.title}
          >
            <TextInput
              id="invoice-title"
              value={form.title}
              placeholder={formCopy.titlePlaceholder}
              autoComplete="off"
              invalid={Boolean(errors.title)}
              disabled={disabled}
              onChange={(event) => update('title', event.target.value)}
            />
          </Field>

          <Field
            label={formCopy.taxNo}
            htmlFor="invoice-tax-no"
            hint={formCopy.taxNoHint}
            error={errors.taxNo}
          >
            <TextInput
              id="invoice-tax-no"
              value={form.taxNo}
              placeholder={formCopy.taxNoPlaceholder}
              autoComplete="off"
              invalid={Boolean(errors.taxNo)}
              disabled={disabled}
              onChange={(event) => update('taxNo', event.target.value)}
            />
          </Field>

          <Field
            label={emailLabel}
            htmlFor="invoice-email"
            hint={formCopy.emailHint}
            error={errors.email}
          >
            <TextInput
              id="invoice-email"
              type="email"
              value={form.email}
              placeholder={formCopy.emailPlaceholder}
              autoComplete="email"
              invalid={Boolean(errors.email)}
              disabled={disabled}
              onChange={(event) => update('email', event.target.value)}
            />
          </Field>

          <Field
            label={formCopy.note}
            htmlFor="invoice-note"
            hint={
              <>
                {formCopy.noteHint} · {formCopy.noteCount(runeLength(form.note))}
              </>
            }
            error={errors.note}
          >
            <TextArea
              id="invoice-note"
              rows={3}
              value={form.note}
              placeholder={formCopy.notePlaceholder}
              invalid={Boolean(errors.note)}
              disabled={disabled}
              onChange={(event) => update('note', event.target.value)}
            />
          </Field>
        </div>

        <section
          role="region"
          aria-label={previewCopy.title}
          className="glass-inset mt-5 px-4 py-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 className="text-meta font-medium text-ink">{previewCopy.title}</h3>
            <p className="text-caption text-ink-3">{previewCopy.hint}</p>
          </div>
          <dl className="mt-3 grid gap-3 sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="text-caption text-ink-3">{previewCopy.rate}</dt>
              <dd className="mt-0.5 tabular-nums text-meta text-ink">
                {activeKind ? formatTaxRatePercent(activeKind.tax_rate_bps) : copy.common.none}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-caption text-ink-3">{previewCopy.tax}</dt>
              <dd className="mt-0.5 tabular-nums text-meta text-ink">
                {previewTax !== null ? formatCents(previewTax) : copy.common.none}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-caption text-ink-3">{previewCopy.face}</dt>
              <dd className="mt-0.5 tabular-nums text-meta text-ink">
                {previewFace !== null ? formatCents(previewFace) : copy.common.none}
              </dd>
            </div>
          </dl>
          {previewAmount === null ? (
            <p className="mt-2 text-caption leading-5 text-ink-3">{previewCopy.pending}</p>
          ) : null}
        </section>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button type="submit" loading={mutation.isPending} disabled={!canApply}>
            {mutation.isPending ? formCopy.submitting : formCopy.submit}
          </Button>
        </div>
      </form>
    </Section>
  )
}
