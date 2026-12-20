/**
 * 运营后台 · 荣誉勋章配置（GET/PUT /api/growth/medals，root-only）。
 *
 * 勋章按成长值自动点亮，纯展示：可配置标识、名称、图标、说明、所需成长值与
 * 排序，并单独启用/停用（停用只从用户页隐藏，配置保留）。保存前按后端规则
 * 校验（标识小写 slug 唯一、名称 1–50、说明 ≤200、图标 ≤16、成长值 0..1e12、
 * 排序 0..10000、最多 50 枚），成功后用响应重置基线并失效成长查询。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Button, Empty, useToast } from '@/ui'
import { GROWTH_QUERY_PREFIX } from '@/features/growth/api'
import {
  GROWTH_MAX_MEDAL_DESC_RUNES,
  GROWTH_MAX_MEDALS,
} from '@/features/growth/types'
import { runeLength } from '@/features/direct-ip/validation'

import {
  ErrorBlock,
  Field,
  Section,
  TableSkeleton,
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'
import {
  growthMedalsFormFromRows,
  growthMedalsQuery,
  growthMedalsSignature,
  newGrowthMedalRow,
  saveAdminGrowthMedals,
  validateGrowthMedalsForm,
  type GrowthMedalRowErrors,
  type GrowthMedalsFieldErrors,
  type GrowthMedalsFormState,
} from './growth-api'

const page = copy.pages.adminGrowth
const medals = page.medals
const fields = medals.fields

const emptyErrors: GrowthMedalsFieldErrors = { rows: [] }

export function GrowthMedalsSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const medalsQuery = useQuery(growthMedalsQuery())
  const rows = medalsQuery.data
  const signature = rows ? growthMedalsSignature(rows) : ''

  const [form, setForm] = useState<GrowthMedalsFormState | null>(null)
  const [errors, setErrors] = useState<GrowthMedalsFieldErrors>(emptyErrors)

  useEffect(() => {
    if (!rows) return
    setForm(growthMedalsFormFromRows(rows))
    setErrors(emptyErrors)
  }, [signature])

  const save = useMutation({
    mutationFn: saveAdminGrowthMedals,
    onSuccess: (saved) => {
      setForm(growthMedalsFormFromRows(saved))
      setErrors(emptyErrors)
      toast.show({ title: medals.saved, tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: GROWTH_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const patch = (index: number, field: keyof GrowthMedalsFormState['rows'][number], value: string | boolean) => {
    setForm((prev) => {
      if (!prev) return prev
      const next = prev.rows.map((row, i) =>
        i === index ? { ...row, [field]: value } : row,
      )
      return { rows: next }
    })
    setErrors((prev) => {
      const next = prev.rows.map((row, i) => (i === index ? { ...row, [field]: undefined } : row))
      return { ...prev, rows: next }
    })
  }

  let body
  if (medalsQuery.isPending || !form) {
    body = <TableSkeleton rows={3} columns={3} />
  } else if (medalsQuery.isError) {
    body = (
      <ErrorBlock
        error={medalsQuery.error}
        onRetry={() => void medalsQuery.refetch()}
      />
    )
  } else {
    body = (
      <form
        className="space-y-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          const validation = validateGrowthMedalsForm(form)
          setErrors(validation.errors)
          if (!validation.payload) return
          save.mutate(validation.payload)
        }}
      >
        {form.rows.length === 0 ? (
          <Empty
            title={medals.emptyTitle}
            reason={medals.emptyReason}
            next={medals.emptyNext}
          />
        ) : (
          <div className="space-y-3">
            {form.rows.map((row, index) => {
              const rowError: GrowthMedalRowErrors = errors.rows[index] ?? {}
              return (
                <div
                  key={index}
                  className="space-y-3 rounded-lg border border-line p-4"
                  aria-label={medals.rowLabel(index + 1)}
                >
                  <div className="grid gap-3 md:grid-cols-4">
                    <Field label={fields.code} htmlFor={`medal-code-${index}`} hint={fields.codeHint} error={rowError.code}>
                      <TextInput
                        id={`medal-code-${index}`}
                        value={row.code}
                        placeholder={fields.codePlaceholder}
                        onChange={(event) => patch(index, 'code', event.target.value)}
                        invalid={Boolean(rowError.code)}
                      />
                    </Field>
                    <Field label={fields.name} htmlFor={`medal-name-${index}`} error={rowError.name}>
                      <TextInput
                        id={`medal-name-${index}`}
                        value={row.name}
                        placeholder={fields.namePlaceholder}
                        onChange={(event) => patch(index, 'name', event.target.value)}
                        invalid={Boolean(rowError.name)}
                      />
                    </Field>
                    <Field label={fields.icon} htmlFor={`medal-icon-${index}`} hint={fields.iconHint} error={rowError.icon}>
                      <TextInput
                        id={`medal-icon-${index}`}
                        value={row.icon}
                        placeholder={fields.iconPlaceholder}
                        onChange={(event) => patch(index, 'icon', event.target.value)}
                        invalid={Boolean(rowError.icon)}
                      />
                    </Field>
                    <Field label={fields.minGrowth} htmlFor={`medal-growth-${index}`} hint={fields.minGrowthHint} error={rowError.minGrowth}>
                      <TextInput
                        id={`medal-growth-${index}`}
                        value={row.minGrowth}
                        inputMode="numeric"
                        onChange={(event) => patch(index, 'minGrowth', event.target.value)}
                        invalid={Boolean(rowError.minGrowth)}
                      />
                    </Field>
                  </div>
                  <div className="grid gap-3 md:grid-cols-4">
                    <Field label={fields.sort} htmlFor={`medal-sort-${index}`} hint={fields.sortHint} error={rowError.sort}>
                      <TextInput
                        id={`medal-sort-${index}`}
                        value={row.sort}
                        inputMode="numeric"
                        onChange={(event) => patch(index, 'sort', event.target.value)}
                        invalid={Boolean(rowError.sort)}
                      />
                    </Field>
                    <Field
                      label={fields.description}
                      htmlFor={`medal-desc-${index}`}
                      hint={`${fields.descriptionHint}（${runeLength(row.description.trim())}/${GROWTH_MAX_MEDAL_DESC_RUNES}）`}
                      error={rowError.description}
                      className="md:col-span-2"
                    >
                      <TextInput
                        id={`medal-desc-${index}`}
                        value={row.description}
                        placeholder={fields.descriptionPlaceholder}
                        onChange={(event) => patch(index, 'description', event.target.value)}
                        invalid={Boolean(rowError.description)}
                      />
                    </Field>
                    <div className="flex items-end gap-3">
                      <label className="flex items-center gap-2 text-body text-ink">
                        <input
                          type="checkbox"
                          checked={row.enabled}
                          onChange={(event) => patch(index, 'enabled', event.target.checked)}
                        />
                        {medals.enabledLabel}
                      </label>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          setForm((prev) =>
                            prev
                              ? { rows: prev.rows.filter((_, i) => i !== index) }
                              : prev,
                          )
                          setErrors((prev) => ({
                            ...prev,
                            rows: prev.rows.filter((_, i) => i !== index),
                          }))
                        }}
                      >
                        {medals.remove}
                      </Button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {errors.general ? (
          <p className="text-meta text-danger" role="alert">
            {errors.general}
          </p>
        ) : null}
        <p className="text-meta tabular-nums text-ink-3">
          {medals.count(form.rows.length)}
        </p>
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="secondary"
            disabled={form.rows.length >= GROWTH_MAX_MEDALS}
            onClick={() =>
              setForm((prev) =>
                prev ? { rows: [...prev.rows, newGrowthMedalRow(prev.rows)] } : prev,
              )
            }
          >
            {medals.add}
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? medals.saving : medals.save}
          </Button>
        </div>
      </form>
    )
  }

  return (
    <Section title={medals.title} hint={medals.hint}>
      {body}
    </Section>
  )
}
