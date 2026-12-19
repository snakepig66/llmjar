/**
 * 运营后台 · WAF 封禁策略配置（GET/PUT /api/admin/waf/config）。
 *
 * 开关与默认封禁时长（1–43200 分钟的整数，默认 60）。保存前按后端规则校验并
 * 展示字段错误；成功后用响应重置基线、toast 并失效 WAF 相关查询。页面明确
 * 说明该配置只控制本地封禁台账与中间件拦截，不同步 Cloudflare 等外部防火墙。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { SaveBar, Switch, useToast } from '@/ui'

import {
  ADMIN_WAF_QUERY_PREFIX,
  adminWafConfigQuery,
  saveAdminWafConfig,
  validateWafConfigForm,
  wafConfigFormFromConfig,
  wafConfigSignature,
  type WafConfigFieldErrors,
  type WafConfigFormState,
} from './waf-api'
import { ErrorBlock, Field, Notice, Section, TableSkeleton, TextInput } from './components'
import { adminErrorMessage } from './errors'

const configCopy = copy.pages.adminWaf.config

export function WafConfigSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const configQuery = useQuery(adminWafConfigQuery())
  const config = configQuery.data
  const signature = config ? wafConfigSignature(config) : ''

  const [form, setForm] = useState<WafConfigFormState | null>(null)
  const [baseline, setBaseline] = useState<WafConfigFormState | null>(null)
  const [errors, setErrors] = useState<WafConfigFieldErrors>({})

  // 每次成功的读取（首次、重试、保存后刷新）都成为新基线，服务端归一化后的
  // 值会回填表单并重置未保存标记。
  useEffect(() => {
    if (!config) return
    const next = wafConfigFormFromConfig(config)
    setForm(next)
    setBaseline(next)
    setErrors({})
  }, [signature])

  const save = useMutation({
    mutationFn: saveAdminWafConfig,
    onSuccess: async (saved) => {
      const next = wafConfigFormFromConfig(saved)
      setForm(next)
      setBaseline(next)
      setErrors({})
      toast.show({ title: configCopy.saved, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: ADMIN_WAF_QUERY_PREFIX })
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function update(patch: Partial<WafConfigFormState>) {
    setForm((current) => (current ? { ...current, ...patch } : current))
    setErrors((current) => {
      if (!('defaultMinutes' in patch) || !current.defaultMinutes) return current
      const next = { ...current }
      delete next.defaultMinutes
      return next
    })
  }

  function handleReset() {
    if (save.isPending || !baseline) return
    setForm(baseline)
    setErrors({})
  }

  function handleSave() {
    if (save.isPending || !form) return
    const result = validateWafConfigForm(form)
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
        <Notice tone="neutral" title={configCopy.localNoticeTitle} className="mb-5">
          <p>{configCopy.localNotice}</p>
        </Notice>
        <Switch
          checked={form.enabled}
          disabled={save.isPending}
          label={configCopy.enabled}
          description={configCopy.enabledHint}
          onCheckedChange={(enabled) => update({ enabled })}
        />
        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field
            label={configCopy.defaultBanMinutes}
            htmlFor="waf-default-ban-minutes"
            hint={configCopy.defaultBanMinutesHint}
            error={errors.defaultMinutes}
          >
            <TextInput
              id="waf-default-ban-minutes"
              value={form.defaultMinutes}
              inputMode="numeric"
              placeholder={configCopy.defaultBanMinutesPlaceholder}
              invalid={Boolean(errors.defaultMinutes)}
              disabled={save.isPending}
              onChange={(event) => update({ defaultMinutes: event.target.value })}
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
