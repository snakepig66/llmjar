/**
 * 运营后台 · IP 直连配置（GET/PUT /api/admin/direct-ip/config）。
 *
 * 开关、累计充值门槛（元↔分，BigInt 精确）与节点选项（每行一个，保存时
 * trim/去重/忽略空行，1..50 可打印字符、最多 100 个）。保存前按后端规则
 * 校验并展示字段错误；成功后用响应重置基线、toast 并失效 IP 直连相关查询。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { SaveBar, Switch, useToast } from '@/ui'
import { DIRECT_IP_QUERY_PREFIX } from '@/features/direct-ip/api'

import {
  adminDirectIPConfigQuery,
  directIPConfigFormFromConfig,
  directIPConfigSignature,
  parseDirectIPNodeOptions,
  saveAdminDirectIPConfig,
  validateDirectIPConfigForm,
  type DirectIPConfigFieldErrors,
  type DirectIPConfigFormState,
} from './direct-ip-api'
import { ErrorBlock, Field, Section, TableSkeleton, TextArea, TextInput } from './components'
import { adminErrorMessage } from './errors'

const configCopy = copy.pages.adminDirectIp.config

export function DirectIPConfigSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const configQuery = useQuery(adminDirectIPConfigQuery())
  const config = configQuery.data
  const signature = config ? directIPConfigSignature(config) : ''

  const [form, setForm] = useState<DirectIPConfigFormState | null>(null)
  const [baseline, setBaseline] = useState<DirectIPConfigFormState | null>(null)
  const [errors, setErrors] = useState<DirectIPConfigFieldErrors>({})

  // 每次成功的读取（首次、重试、保存后刷新）都成为新基线，服务端归一化后的
  // 值（trim / 去重 / 门槛格式）会回填表单并重置未保存标记。
  useEffect(() => {
    if (!config) return
    const next = directIPConfigFormFromConfig(config)
    setForm(next)
    setBaseline(next)
    setErrors({})
  }, [signature])

  const save = useMutation({
    mutationFn: saveAdminDirectIPConfig,
    onSuccess: async (saved) => {
      const next = directIPConfigFormFromConfig(saved)
      setForm(next)
      setBaseline(next)
      setErrors({})
      toast.show({ title: configCopy.saved, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: DIRECT_IP_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function update(patch: Partial<DirectIPConfigFormState>) {
    setForm((current) => (current ? { ...current, ...patch } : current))
    setErrors((current) => {
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch)) {
        if (key in next) {
          delete next[key as keyof DirectIPConfigFieldErrors]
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
    const result = validateDirectIPConfigForm(form)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    save.mutate(result.payload)
  }

  const parsedCount = form ? parseDirectIPNodeOptions(form.nodeOptions).nodes.length : 0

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
          onCheckedChange={(enabled) => update({ enabled })}
        />
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field
            label={configCopy.minTopUp}
            htmlFor="direct-ip-min-topup"
            hint={configCopy.minTopUpHint}
            error={errors.minTopUp}
          >
            <TextInput
              id="direct-ip-min-topup"
              value={form.minTopUp}
              inputMode="decimal"
              placeholder={configCopy.minTopUpPlaceholder}
              invalid={Boolean(errors.minTopUp)}
              disabled={save.isPending}
              onChange={(event) => update({ minTopUp: event.target.value })}
            />
          </Field>
          <Field
            label={configCopy.nodeOptions}
            htmlFor="direct-ip-node-options"
            hint={configCopy.nodeOptionsHint}
            error={errors.nodeOptions}
            className="sm:col-span-2"
          >
            <TextArea
              id="direct-ip-node-options"
              rows={4}
              value={form.nodeOptions}
              placeholder={configCopy.nodeOptionsPlaceholder}
              invalid={Boolean(errors.nodeOptions)}
              disabled={save.isPending}
              onChange={(event) => update({ nodeOptions: event.target.value })}
            />
            <p className="mt-1 tabular-nums text-caption text-ink-3">
              {configCopy.nodeCount(parsedCount)}
            </p>
          </Field>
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
