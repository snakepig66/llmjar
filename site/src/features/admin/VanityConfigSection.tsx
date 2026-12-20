/**
 * 运营后台 · 渠道靓号定价（GET/PUT /api/growth/vanity-config，root-only）。
 *
 * 每一档覆盖一组号码规律与最少位数，并给出 SC 价格；价格为 0 的档位等于
 * 暂不售卖。关闭「开放靓号购买」后所有号码都不可购买，已购买的号码仍归买家。
 * 前端校验与后端一致（标志唯一、规律不跨档重复、位数 4–12、价格 0–1e12、
 * 最多 12 档、开启时至少一档有价）。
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
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'
import {
  VANITY_MAX_TIERS,
  VANITY_PATTERN_CODES,
  adminVanityConfigQuery,
  newVanityTierRow,
  saveAdminVanityConfig,
  validateVanityConfigForm,
  vanityConfigFormFromConfig,
  vanityConfigSignature,
  type VanityConfigFieldErrors,
  type VanityConfigFormState,
  type VanityTierRowForm,
} from './growth-api'

const page = copy.pages.adminVanity
const fields = page.fields

const emptyErrors: VanityConfigFieldErrors = { rows: [] }

export function VanityConfigSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const configQuery = useQuery(adminVanityConfigQuery())
  const config = configQuery.data
  const signature = config ? vanityConfigSignature(config) : ''

  const [form, setForm] = useState<VanityConfigFormState | null>(null)
  const [errors, setErrors] = useState<VanityConfigFieldErrors>(emptyErrors)

  useEffect(() => {
    if (!config) return
    setForm(vanityConfigFormFromConfig(config))
    setErrors(emptyErrors)
  }, [signature])

  const save = useMutation({
    mutationFn: saveAdminVanityConfig,
    onSuccess: (saved) => {
      setForm(vanityConfigFormFromConfig(saved))
      setErrors(emptyErrors)
      toast.show({ title: page.saved, tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: GROWTH_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const patchRow = (index: number, patch: Partial<VanityTierRowForm>) => {
    setForm((prev) => {
      if (!prev) return prev
      const rows = prev.rows.map((row, i) => (i === index ? { ...row, ...patch } : row))
      return { ...prev, rows }
    })
    setErrors((prev) => {
      const rows = prev.rows.map((row, i) => (i === index ? {} : row))
      return { ...prev, general: undefined, rows }
    })
  }

  const togglePattern = (index: number, pattern: string, next: boolean) => {
    setForm((prev) => {
      if (!prev) return prev
      const rows = prev.rows.map((row, i) => {
        if (i !== index) return row
        const patterns = next
          ? [...row.patterns.filter((value) => value !== pattern), pattern]
          : row.patterns.filter((value) => value !== pattern)
        return { ...row, patterns }
      })
      return { ...prev, rows }
    })
    setErrors((prev) => {
      const rows = prev.rows.map((row, i) => (i === index ? {} : row))
      return { ...prev, general: undefined, rows }
    })
  }

  let body
  if (configQuery.isPending || !form) {
    body = <TableSkeleton rows={2} columns={4} />
  } else if (configQuery.isError) {
    body = (
      <ErrorBlock error={configQuery.error} onRetry={() => void configQuery.refetch()} />
    )
  } else {
    body = (
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          const validation = validateVanityConfigForm(form)
          setErrors(validation.errors)
          if (!validation.payload) return
          save.mutate(validation.payload)
        }}
      >
        <Switch
          checked={form.enabled}
          onCheckedChange={(checked) => setForm({ ...form, enabled: checked })}
          label={page.enabled}
          description={page.enabledHint}
        />

        {errors.general ? (
          <p className="text-meta text-danger" role="alert">
            {errors.general}
          </p>
        ) : null}

        <p className="text-meta tabular-nums text-ink-3">{page.count(form.rows.length)}</p>

        <div className="space-y-4">
          {form.rows.map((row, index) => {
            const rowErrors = errors.rows[index] ?? {}
            return (
              <div
                key={index}
                className="glass-inset space-y-3 p-4"
                role="group"
                aria-label={page.rowLabel(index + 1)}
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field
                    label={fields.code}
                    htmlFor={`vanity-code-${index}`}
                    hint={page.hints.code}
                    error={rowErrors.code}
                  >
                    <TextInput
                      id={`vanity-code-${index}`}
                      mono
                      value={row.code}
                      invalid={Boolean(rowErrors.code)}
                      onChange={(event) => patchRow(index, { code: event.target.value })}
                    />
                  </Field>
                  <Field
                    label={fields.name}
                    htmlFor={`vanity-name-${index}`}
                    hint={page.hints.name}
                    error={rowErrors.name}
                  >
                    <TextInput
                      id={`vanity-name-${index}`}
                      value={row.name}
                      invalid={Boolean(rowErrors.name)}
                      onChange={(event) => patchRow(index, { name: event.target.value })}
                    />
                  </Field>
                  <Field
                    label={fields.minLen}
                    htmlFor={`vanity-min-len-${index}`}
                    hint={page.hints.minLen}
                    error={rowErrors.minLen}
                  >
                    <TextInput
                      id={`vanity-min-len-${index}`}
                      inputMode="numeric"
                      mono
                      value={row.minLen}
                      invalid={Boolean(rowErrors.minLen)}
                      onChange={(event) => patchRow(index, { minLen: event.target.value })}
                    />
                  </Field>
                  <Field
                    label={fields.price}
                    htmlFor={`vanity-price-${index}`}
                    hint={page.hints.price}
                    error={rowErrors.price}
                  >
                    <TextInput
                      id={`vanity-price-${index}`}
                      inputMode="numeric"
                      mono
                      value={row.price}
                      invalid={Boolean(rowErrors.price)}
                      onChange={(event) => patchRow(index, { price: event.target.value })}
                    />
                  </Field>
                </div>

                <fieldset className="space-y-2">
                  <legend className="text-body font-medium text-ink">
                    {fields.patterns}
                  </legend>
                  <div className="flex flex-wrap gap-3">
                    {VANITY_PATTERN_CODES.map((pattern) => {
                      const label = page.patterns[pattern]
                      const checked = row.patterns.includes(pattern)
                      return (
                        <label
                          key={pattern}
                          className="flex items-center gap-2 text-meta text-ink-2"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(event) =>
                              togglePattern(index, pattern, event.target.checked)
                            }
                          />
                          {label}
                        </label>
                      )
                    })}
                  </div>
                  {rowErrors.patterns ? (
                    <p className="text-meta text-danger" role="alert">
                      {rowErrors.patterns}
                    </p>
                  ) : null}
                </fieldset>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setForm((prev) =>
                      prev
                        ? { ...prev, rows: prev.rows.filter((_, i) => i !== index) }
                        : prev,
                    )
                  }
                  aria-label={page.removeLabel(index + 1)}
                >
                  {page.remove}
                </Button>
              </div>
            )
          })}
        </div>

        {form.rows.length === 0 ? (
          <div className="glass-inset p-4">
            <p className="text-body font-medium text-ink">{page.emptyTitle}</p>
            <p className="mt-1 text-meta leading-5 text-ink-3">{page.emptyReason}</p>
            <p className="mt-1 text-meta leading-5 text-ink-3">{page.emptyNext}</p>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            disabled={form.rows.length >= VANITY_MAX_TIERS}
            onClick={() => setForm({ ...form, rows: [...form.rows, newVanityTierRow()] })}
          >
            {page.add}
          </Button>
          <Button disabled={save.isPending} type="submit">
            {save.isPending ? page.saving : page.save}
          </Button>
        </div>
      </form>
    )
  }

  return (
    <Section title={page.title} hint={page.lead}>
      {body}
    </Section>
  )
}
