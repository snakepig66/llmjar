/**
 * 运营后台 · 新建 IP 封禁弹窗（POST /api/admin/waf/bans）。
 *
 * IP 支持 IPv4/IPv6（拒绝 CIDR、端口、协议前缀与空白）；分钟留空则由后端
 * 使用配置里的默认时长；原因必填 1–255 字符。409（已封禁）映射到 IP 字段，
 * 其余服务端错误在弹窗内展示，保留用户输入供修正。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { Button, Dialog, useToast } from '@/ui'

import {
  ADMIN_WAF_QUERY_PREFIX,
  createAdminWafBan,
  validateWafBanForm,
  type WafBanFieldErrors,
  type WafBanFormState,
} from './waf-api'
import { Field, Notice, TextArea, TextInput } from './components'
import { adminErrorMessage } from './errors'

const dialog = copy.pages.adminWaf.bans.createDialog

const EMPTY_FORM: WafBanFormState = { ip: '', minutes: '', reason: '' }

export interface WafBanDialogProps {
  /** null 表示配置尚未加载成功，此时文案不回显具体默认值。 */
  defaultMinutes: number | null
  onClose: () => void
}

export function WafBanDialog(props: WafBanDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [form, setForm] = useState<WafBanFormState>(EMPTY_FORM)
  const [errors, setErrors] = useState<WafBanFieldErrors>({})
  const [submitError, setSubmitError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: createAdminWafBan,
    onSuccess: async () => {
      toast.show({ title: dialog.toast, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: ADMIN_WAF_QUERY_PREFIX })
      props.onClose()
    },
    onError: (error) => {
      const message = adminErrorMessage(error)
      // 409 表示该 IP 已有生效封禁，定位到 IP 字段；其余错误（400 校验、
      // 500 等）在弹窗顶部展示。
      if (error instanceof ApiError && error.status === 409) {
        setErrors((current) => ({ ...current, ip: message }))
        setSubmitError(null)
        return
      }
      setSubmitError(message)
    },
  })

  const minutesHint =
    props.defaultMinutes === null
      ? dialog.minutesHintUnknown
      : dialog.minutesHint(props.defaultMinutes)
  const minutesPlaceholder =
    props.defaultMinutes === null
      ? dialog.minutesPlaceholderUnknown
      : dialog.minutesPlaceholder(props.defaultMinutes)

  function update(patch: Partial<WafBanFormState>) {
    setForm((current) => ({ ...current, ...patch }))
    setSubmitError(null)
    setErrors((current) => {
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch) as Array<keyof WafBanFormState>) {
        if (next[key]) {
          delete next[key]
          changed = true
        }
      }
      return changed ? next : current
    })
  }

  function handleConfirm() {
    if (mutation.isPending) return
    const result = validateWafBanForm(form)
    if (!result.payload) {
      setErrors(result.errors)
      setSubmitError(null)
      return
    }
    setErrors({})
    setSubmitError(null)
    mutation.mutate(result.payload)
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !mutation.isPending) props.onClose()
      }}
      title={dialog.title}
      description={dialog.description}
      footer={
        <>
          <Button
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => props.onClose()}
          >
            {copy.common.cancel}
          </Button>
          <Button loading={mutation.isPending} onClick={handleConfirm}>
            {dialog.confirm}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field
          label={dialog.ip}
          htmlFor="waf-ban-ip"
          hint={dialog.ipHint}
          error={errors.ip}
        >
          <TextInput
            id="waf-ban-ip"
            value={form.ip}
            mono
            autoComplete="off"
            placeholder={dialog.ipPlaceholder}
            invalid={Boolean(errors.ip)}
            disabled={mutation.isPending}
            onChange={(event) => update({ ip: event.target.value })}
          />
        </Field>
        <Field
          label={dialog.minutes}
          htmlFor="waf-ban-minutes"
          hint={minutesHint}
          error={errors.minutes}
        >
          <TextInput
            id="waf-ban-minutes"
            value={form.minutes}
            inputMode="numeric"
            autoComplete="off"
            placeholder={minutesPlaceholder}
            invalid={Boolean(errors.minutes)}
            disabled={mutation.isPending}
            onChange={(event) => update({ minutes: event.target.value })}
          />
        </Field>
        <Field
          label={dialog.reason}
          htmlFor="waf-ban-reason"
          hint={dialog.reasonHint}
          error={errors.reason}
        >
          <TextArea
            id="waf-ban-reason"
            rows={3}
            value={form.reason}
            placeholder={dialog.reasonPlaceholder}
            invalid={Boolean(errors.reason)}
            disabled={mutation.isPending}
            onChange={(event) => update({ reason: event.target.value })}
          />
        </Field>
        {submitError ? <Notice tone="warning" title={submitError} /> : null}
      </div>
    </Dialog>
  )
}
