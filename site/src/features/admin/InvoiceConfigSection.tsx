/**
 * 运营后台 · 开票配置（GET/PUT /api/admin/invoices/config）。
 *
 * 开关、最低开票金额（元↔分，BigInt 精确）、邮箱必填开关与发票类型列表
 *（编码/名称/税率百分比）。保存前按后端规则校验（编码格式与唯一、名称长度、
 * 税率 0–50%、最多 20 个类型）；成功后用响应重置基线、toast 并失效全部
 * ['invoices'] 查询，让审核列表与用户页一起刷新。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Button, SaveBar, Switch, useToast } from '@/ui'
import { INVOICE_QUERY_PREFIX } from '@/features/invoices/api'
import { INVOICE_MAX_KINDS } from '@/features/invoices/types'

import {
  adminInvoiceConfigQuery,
  invoiceConfigFormFromConfig,
  invoiceConfigSignature,
  saveAdminInvoiceConfig,
  validateInvoiceConfigForm,
  type InvoiceConfigFieldErrors,
  type InvoiceConfigFormState,
  type InvoiceKindFormRow,
} from './invoices-api'
import { ErrorBlock, Field, Section, TableSkeleton, TextInput } from './components'
import { adminErrorMessage } from './errors'

const configCopy = copy.pages.adminInvoices.config

export function InvoiceConfigSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const configQuery = useQuery(adminInvoiceConfigQuery())
  const config = configQuery.data
  const signature = config ? invoiceConfigSignature(config) : ''

  const [form, setForm] = useState<InvoiceConfigFormState | null>(null)
  const [baseline, setBaseline] = useState<InvoiceConfigFormState | null>(null)
  const [errors, setErrors] = useState<InvoiceConfigFieldErrors>({})

  // 每次成功的读取（首次、重试、保存后刷新）都成为新基线，服务端归一化后的
  // 值（trim / 类型编码 / 门槛 / 税率格式）回填表单并重置未保存标记。
  useEffect(() => {
    if (!config) return
    const next = invoiceConfigFormFromConfig(config)
    setForm(next)
    setBaseline(next)
    setErrors({})
  }, [signature])

  const save = useMutation({
    mutationFn: saveAdminInvoiceConfig,
    onSuccess: async (saved) => {
      const next = invoiceConfigFormFromConfig(saved)
      setForm(next)
      setBaseline(next)
      setErrors({})
      toast.show({ title: configCopy.saved, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: INVOICE_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function clearErrors(keys: Array<keyof InvoiceConfigFieldErrors>) {
    setErrors((current) => {
      if (!keys.some((key) => key in current)) return current
      const next = { ...current }
      for (const key of keys) delete next[key]
      return next
    })
  }

  function updateMinAmount(value: string) {
    setForm((current) => (current ? { ...current, minAmount: value } : current))
    clearErrors(['minAmount'])
  }

  function replaceKinds(kinds: InvoiceKindFormRow[]) {
    setForm((current) => (current ? { ...current, kinds } : current))
    clearErrors(['kinds', 'kindsGeneral'])
  }

  function updateKind<K extends keyof InvoiceKindFormRow>(
    index: number,
    key: K,
    value: InvoiceKindFormRow[K],
  ) {
    setForm((current) =>
      current
        ? {
            ...current,
            kinds: current.kinds.map((row, rowIndex) =>
              rowIndex === index ? { ...row, [key]: value } : row,
            ),
          }
        : current,
    )
    setErrors((current) => {
      const rowErrors = current.kinds
      const rowError = rowErrors?.[index]
      if (!rowError) return current
      let errorKey: keyof typeof rowError
      if (key === 'code') errorKey = 'code'
      else if (key === 'name') errorKey = 'name'
      else errorKey = 'taxRate'
      if (!(errorKey in rowError)) return current
      const nextRow = { ...rowError }
      delete nextRow[errorKey]
      const nextRows = [...(rowErrors ?? [])]
      if (Object.keys(nextRow).length === 0) delete nextRows[index]
      else nextRows[index] = nextRow
      return { ...current, kinds: nextRows }
    })
  }

  function handleAddKind() {
    if (save.isPending || !form || form.kinds.length >= INVOICE_MAX_KINDS) return
    replaceKinds([...form.kinds, { code: '', name: '', taxRatePercent: '' }])
  }

  function handleRemoveKind(index: number) {
    if (save.isPending || !form) return
    replaceKinds(form.kinds.filter((_, rowIndex) => rowIndex !== index))
  }

  function handleReset() {
    if (save.isPending || !baseline) return
    setForm(baseline)
    setErrors({})
  }

  function handleSave() {
    if (save.isPending || !form) return
    const result = validateInvoiceConfigForm(form)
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
    const dirty = baseline !== null && JSON.stringify(form) !== JSON.stringify(baseline)
    body = (
      <>
        <Switch
          checked={form.enabled}
          disabled={save.isPending}
          label={configCopy.enabled}
          description={configCopy.enabledHint}
          onCheckedChange={(enabled) => setForm((current) => (current ? { ...current, enabled } : current))}
        />
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field
            label={configCopy.minAmount}
            htmlFor="invoice-min-amount"
            hint={configCopy.minAmountHint}
            error={errors.minAmount}
          >
            <TextInput
              id="invoice-min-amount"
              value={form.minAmount}
              inputMode="decimal"
              placeholder={configCopy.minAmountPlaceholder}
              invalid={Boolean(errors.minAmount)}
              disabled={save.isPending}
              onChange={(event) => updateMinAmount(event.target.value)}
            />
          </Field>
          <div className="sm:pt-1">
            <Switch
              checked={form.emailRequired}
              disabled={save.isPending}
              label={configCopy.emailRequired}
              description={configCopy.emailRequiredHint}
              onCheckedChange={(emailRequired) =>
                setForm((current) => (current ? { ...current, emailRequired } : current))
              }
            />
          </div>
        </div>

        <div className="mt-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-body font-medium text-ink">{configCopy.kinds}</h3>
              <p className="mt-1 max-w-3xl text-meta leading-5 text-ink-3">
                {configCopy.kindsHint}
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={save.isPending || form.kinds.length >= INVOICE_MAX_KINDS}
              onClick={handleAddKind}
            >
              {configCopy.addKind}
            </Button>
          </div>

          {form.kinds.length === 0 ? (
            <p className="mt-3 text-meta leading-5 text-ink-3">{configCopy.kindsEmpty}</p>
          ) : (
            <div className="mt-3 space-y-3">
              {form.kinds.map((row, index) => {
                const position = index + 1
                const rowError = errors.kinds?.[index]
                return (
                  <div
                    key={index}
                    role="group"
                    aria-label={configCopy.kindRow(position)}
                    className="glass-inset grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,140px)_auto] sm:items-end"
                  >
                    <Field
                      label={configCopy.code}
                      htmlFor={`invoice-kind-code-${index}`}
                      error={rowError?.code}
                    >
                      <TextInput
                        id={`invoice-kind-code-${index}`}
                        value={row.code}
                        placeholder={configCopy.codePlaceholder}
                        autoComplete="off"
                        spellCheck={false}
                        mono
                        invalid={Boolean(rowError?.code)}
                        disabled={save.isPending}
                        onChange={(event) => updateKind(index, 'code', event.target.value)}
                      />
                    </Field>
                    <Field
                      label={configCopy.name}
                      htmlFor={`invoice-kind-name-${index}`}
                      error={rowError?.name}
                    >
                      <TextInput
                        id={`invoice-kind-name-${index}`}
                        value={row.name}
                        placeholder={configCopy.namePlaceholder}
                        autoComplete="off"
                        invalid={Boolean(rowError?.name)}
                        disabled={save.isPending}
                        onChange={(event) => updateKind(index, 'name', event.target.value)}
                      />
                    </Field>
                    <Field
                      label={configCopy.taxRate}
                      htmlFor={`invoice-kind-tax-${index}`}
                      error={rowError?.taxRate}
                    >
                      <TextInput
                        id={`invoice-kind-tax-${index}`}
                        value={row.taxRatePercent}
                        inputMode="decimal"
                        placeholder={configCopy.taxRatePlaceholder}
                        autoComplete="off"
                        invalid={Boolean(rowError?.taxRate)}
                        disabled={save.isPending}
                        onChange={(event) =>
                          updateKind(index, 'taxRatePercent', event.target.value)
                        }
                      />
                    </Field>
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      className="justify-self-start sm:justify-self-end"
                      aria-label={configCopy.removeKindLabel(position)}
                      disabled={save.isPending}
                      onClick={() => handleRemoveKind(index)}
                    >
                      {configCopy.removeKind}
                    </Button>
                  </div>
                )
              })}
            </div>
          )}

          {errors.kindsGeneral ? (
            <p role="alert" className="mt-2 text-meta leading-5 text-danger">
              {errors.kindsGeneral}
            </p>
          ) : null}
          <p className="mt-3 tabular-nums text-caption text-ink-3">
            {configCopy.kindCount(form.kinds.length)}
          </p>
        </div>

        <SaveBar
          className="mt-5"
          dirty={dirty}
          saving={save.isPending}
          onSave={handleSave}
          onCancel={handleReset}
          saveLabel={configCopy.save}
          savingLabel={copy.common.saving}
          cancelLabel={configCopy.cancel}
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
