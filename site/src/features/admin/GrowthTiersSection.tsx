/**
 * 运营后台 · 成长等级配置（GET/PUT /api/growth/tiers，root-only）。
 *
 * 可编辑档位列表：等级、名称、所需成长值、权益说明；支持增删（最多 20 档）。
 * 保存前按后端规则逐行校验（等级 1–99 唯一升序、所需成长值 0..1e12 且第一档
 * 为 0、后续严格递增、名称 1..50、权益说明 ≤500）；保存成功后用响应重置
 * 基线、toast 并失效 ['growth'] 查询，让用户页与配置页一起刷新。页面明确
 * 说明等级按成长值自动匹配，不自动发放额外权益，权益说明仅用于展示。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Button, Empty, SaveBar, useToast } from '@/ui'
import { GROWTH_QUERY_PREFIX, growthTiersQuery } from '@/features/growth/api'
import { GROWTH_MAX_TIERS } from '@/features/growth/types'
import { runeLength } from '@/features/direct-ip/validation'

import {
  ErrorBlock,
  Field,
  Notice,
  Section,
  TableSkeleton,
  TextArea,
  TextInput,
} from './components'
import {
  growthTiersFormFromTiers,
  growthTiersSignature,
  newGrowthTierRow,
  saveAdminGrowthTiers,
  validateGrowthTiersForm,
  type GrowthTierRowField,
  type GrowthTiersFieldErrors,
  type GrowthTiersFormState,
} from './growth-api'
import { adminErrorMessage } from './errors'

const page = copy.pages.adminGrowth
const fields = page.fields

const emptyErrors: GrowthTiersFieldErrors = { rows: [] }

export function GrowthTiersSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const tiersQuery = useQuery(growthTiersQuery())
  const tiers = tiersQuery.data
  const signature = tiers ? growthTiersSignature(tiers) : ''

  const [form, setForm] = useState<GrowthTiersFormState | null>(null)
  const [baseline, setBaseline] = useState<GrowthTiersFormState | null>(null)
  const [errors, setErrors] = useState<GrowthTiersFieldErrors>(emptyErrors)

  // 每次成功的读取（首次、重试、保存后刷新）都成为新基线；服务端返回的
  // 值回填表单并清除旧的未保存标记。
  useEffect(() => {
    if (!tiers) return
    const next = growthTiersFormFromTiers(tiers)
    setForm(next)
    setBaseline(next)
    setErrors(emptyErrors)
  }, [signature])

  const save = useMutation({
    mutationFn: saveAdminGrowthTiers,
    onSuccess: async (saved) => {
      const next = growthTiersFormFromTiers(saved)
      setForm(next)
      setBaseline(next)
      setErrors(emptyErrors)
      toast.show({ title: page.saved, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: GROWTH_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function updateRow(index: number, key: GrowthTierRowField, value: string) {
    setForm((current) => {
      if (!current) return current
      return {
        rows: current.rows.map((row, rowIndex) =>
          rowIndex === index ? { ...row, [key]: value } : row,
        ),
      }
    })
    setErrors((current) => {
      const rowError = current.rows[index]
      if (!rowError || !(key in rowError)) return current
      const nextRow = { ...rowError }
      delete nextRow[key]
      const nextRows = [...current.rows]
      nextRows[index] = nextRow
      return { ...current, rows: nextRows }
    })
  }

  function handleAdd() {
    if (save.isPending || !form || form.rows.length >= GROWTH_MAX_TIERS) return
    setForm({ rows: [...form.rows, newGrowthTierRow(form.rows)] })
    setErrors(emptyErrors)
  }

  function handleRemove(index: number) {
    if (save.isPending || !form) return
    setForm({ rows: form.rows.filter((_, rowIndex) => rowIndex !== index) })
    setErrors(emptyErrors)
  }

  function handleReset() {
    if (save.isPending || !baseline) return
    setForm(baseline)
    setErrors(emptyErrors)
  }

  function handleSave() {
    if (save.isPending || !form) return
    const result = validateGrowthTiersForm(form)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors(result.errors)
    save.mutate(result.payload)
  }

  const addDisabled =
    !form ||
    tiersQuery.isPending ||
    save.isPending ||
    form.rows.length >= GROWTH_MAX_TIERS
  const dirty =
    baseline !== null && form !== null && JSON.stringify(form) !== JSON.stringify(baseline)

  let body
  if (tiersQuery.isPending || (tiersQuery.isSuccess && !form)) {
    body = <TableSkeleton rows={3} columns={4} />
  } else if (tiersQuery.isError) {
    body = (
      <ErrorBlock
        error={tiersQuery.error}
        onRetry={() => void tiersQuery.refetch()}
      />
    )
  } else if (form) {
    const atLimit = form.rows.length >= GROWTH_MAX_TIERS
    body = (
      <>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-meta tabular-nums text-ink-3">
            {page.count(form.rows.length)}
          </p>
          {atLimit ? (
            <p className="text-meta text-warn-ink">{page.limitReached}</p>
          ) : null}
        </div>

        {errors.general ? (
          <Notice tone="warning" title={errors.general} className="mb-3" />
        ) : null}

        {form.rows.length === 0 ? (
          <Empty
            title={page.emptyTitle}
            reason={page.emptyReason}
            next={page.emptyNext}
          />
        ) : (
          <ul className="space-y-3">
            {form.rows.map((row, index) => {
              const rowError = errors.rows[index] ?? {}
              return (
                <li
                  key={index}
                  role="group"
                  aria-label={page.rowLabel(index + 1)}
                  className="rounded-lg border border-line bg-surface/60 p-4"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-body font-semibold text-ink">
                      {page.rowLabel(index + 1)}
                    </h3>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={page.removeLabel(index + 1, row.name)}
                      disabled={save.isPending}
                      onClick={() => handleRemove(index)}
                    >
                      {page.remove}
                    </Button>
                  </div>
                  <div className="grid gap-4 md:grid-cols-3">
                    <Field
                      label={fields.level}
                      htmlFor={`growth-tier-${index}-level`}
                      hint={fields.levelHint}
                      error={rowError.level}
                    >
                      <TextInput
                        id={`growth-tier-${index}-level`}
                        value={row.level}
                        inputMode="numeric"
                        autoComplete="off"
                        invalid={Boolean(rowError.level)}
                        disabled={save.isPending}
                        onChange={(event) =>
                          updateRow(index, 'level', event.target.value)
                        }
                      />
                    </Field>
                    <Field
                      label={fields.name}
                      htmlFor={`growth-tier-${index}-name`}
                      hint={fields.nameHint}
                      error={rowError.name}
                    >
                      <TextInput
                        id={`growth-tier-${index}-name`}
                        value={row.name}
                        autoComplete="off"
                        placeholder={fields.namePlaceholder}
                        invalid={Boolean(rowError.name)}
                        disabled={save.isPending}
                        onChange={(event) =>
                          updateRow(index, 'name', event.target.value)
                        }
                      />
                    </Field>
                    <Field
                      label={fields.minGrowth}
                      htmlFor={`growth-tier-${index}-min-growth`}
                      hint={fields.minGrowthHint}
                      error={rowError.minGrowth}
                    >
                      <TextInput
                        id={`growth-tier-${index}-min-growth`}
                        value={row.minGrowth}
                        inputMode="numeric"
                        autoComplete="off"
                        invalid={Boolean(rowError.minGrowth)}
                        disabled={save.isPending}
                        onChange={(event) =>
                          updateRow(index, 'minGrowth', event.target.value)
                        }
                      />
                    </Field>
                    <Field
                      label={fields.benefits}
                      htmlFor={`growth-tier-${index}-benefits`}
                      hint={
                        <>
                          {fields.benefitsHint} ·{' '}
                          {page.benefitsCount(runeLength(row.benefits))}
                        </>
                      }
                      error={rowError.benefits}
                      className="md:col-span-3"
                    >
                      <TextArea
                        id={`growth-tier-${index}-benefits`}
                        rows={2}
                        value={row.benefits}
                        placeholder={fields.benefitsPlaceholder}
                        invalid={Boolean(rowError.benefits)}
                        disabled={save.isPending}
                        onChange={(event) =>
                          updateRow(index, 'benefits', event.target.value)
                        }
                      />
                    </Field>
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        <SaveBar
          className="mt-5"
          dirty={dirty}
          saving={save.isPending}
          onSave={handleSave}
          onCancel={handleReset}
          saveLabel={page.save}
          savingLabel={copy.common.saving}
          cancelLabel={page.cancel}
        />
      </>
    )
  }

  return (
    <Section
      title={page.section}
      hint={page.hint}
      action={
        <Button size="sm" disabled={addDisabled} onClick={handleAdd}>
          {page.add}
        </Button>
      }
    >
      <Notice tone="neutral" title={page.noticeTitle}>
        <p>{page.notice}</p>
      </Notice>
      <p className="mt-3 text-meta leading-5 text-ink-3">{page.sourceNotice}</p>
      <div className="mt-5">{body}</div>
    </Section>
  )
}
