/**
 * 买家控制台 · IP 直连申请表单。
 *
 * 仅在功能已开启、累计充值达标且没有待审核申请时可提交；未满足条件时整个
 * 表单禁用。kind 决定地址校验与示例，node_options 非空时用下拉选择（可留空
 * 表示未指定），否则用自由输入；note 最多 500 个字符。前端校验与后端一致，
 * 提交成功后 toast、清空表单、刷新状态与申请记录；服务端错误按语义映射为
 * 中文 toast，409 冲突会重新拉取状态/列表以反映最新占用情况。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { Button, useToast } from '@/ui'
import { TextArea } from '@/features/admin/components'
import { Section } from '@/features/console/components/DataState'
import { Field, Notice, Select, TextInput } from '@/features/console/components/form'

import {
  DIRECT_IP_QUERY_PREFIX,
  submitDirectIPApplication,
  type DirectIPApplicationInput,
} from '../api'
import { directIpErrorMessage } from '../errors'
import { directIPKindLabel } from '../labels'
import {
  DIRECT_IP_KINDS,
  type DirectIPKind,
  type DirectIPStatusOverview,
} from '../types'
import {
  runeLength,
  validateDirectIPApplicationForm,
  type DirectIPApplicationField,
  type DirectIPApplicationFieldErrors,
  type DirectIPApplicationFormState,
} from '../validation'

const page = copy.pages.consoleDirectIp
const formCopy = page.form

function initialForm(): DirectIPApplicationFormState {
  return { kind: 'ipv4', address: '', node: '', note: '' }
}

export interface DirectIPApplicationFormSectionProps {
  status: DirectIPStatusOverview
  /** 提交成功后通知页面把申请记录切回全部并回到第一页。 */
  onSubmitted?: () => void
}

export function DirectIPApplicationFormSection(props: DirectIPApplicationFormSectionProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const status = props.status
  const config = status.config
  const nodeOptions = config.node_options
  const canApply = config.enabled && status.eligible && status.pending === null

  const [form, setForm] = useState<DirectIPApplicationFormState>(initialForm)
  const [errors, setErrors] = useState<DirectIPApplicationFieldErrors>({})

  const mutation = useMutation({
    mutationFn: (input: DirectIPApplicationInput) => submitDirectIPApplication(input),
    onSuccess: async () => {
      toast.show({ title: formCopy.success, tone: 'success' })
      setForm(initialForm())
      setErrors({})
      await queryClient.invalidateQueries({ queryKey: DIRECT_IP_QUERY_PREFIX })
      props.onSubmitted?.()
    },
    onError: (error) => {
      toast.show({ title: directIpErrorMessage(error), tone: 'error' })
      if (error instanceof ApiError && error.status === 409) {
        void queryClient.invalidateQueries({ queryKey: DIRECT_IP_QUERY_PREFIX })
      }
    },
  })

  function clearErrors(keys: DirectIPApplicationField[]) {
    setErrors((current) => {
      if (!keys.some((key) => key in current)) return current
      const next = { ...current }
      for (const key of keys) delete next[key]
      return next
    })
  }

  function update<K extends DirectIPApplicationField>(
    key: K,
    value: DirectIPApplicationFormState[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }))
    if (key === 'kind') {
      clearErrors(['kind', 'address'])
      return
    }
    clearErrors([key])
  }

  function handleKindChange(next: DirectIPKind) {
    update('kind', next)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mutation.isPending || !canApply) return
    const result = validateDirectIPApplicationForm(form, nodeOptions)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    mutation.mutate(result.payload)
  }

  const disabled = !canApply || mutation.isPending
  const addressError = errors.address
  const kindError = errors.kind
  const nodeError = errors.node
  const noteError = errors.note
  const placeholder = formCopy.addressPlaceholders[form.kind]
  const addressHint = formCopy.addressHints[form.kind]

  return (
    <Section title={formCopy.title} hint={formCopy.hint}>
      {status.pending ? (
        <Notice tone="warning" title={formCopy.pendingBlocked} className="mb-4">
          <p>{formCopy.pendingBlockedHint}</p>
        </Notice>
      ) : null}

      <form onSubmit={handleSubmit} noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={formCopy.kind}
            htmlFor="direct-ip-kind"
            error={kindError}
          >
            <Select
              id="direct-ip-kind"
              value={form.kind}
              disabled={disabled}
              onChange={(event) => handleKindChange(event.target.value as DirectIPKind)}
            >
              {DIRECT_IP_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {directIPKindLabel(kind)}
                </option>
              ))}
            </Select>
          </Field>

          <Field
            label={formCopy.address}
            htmlFor="direct-ip-address"
            error={addressError}
            hint={addressHint}
          >
            <TextInput
              id="direct-ip-address"
              value={form.address}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
              mono
              invalid={Boolean(addressError)}
              disabled={disabled}
              onChange={(event) => update('address', event.target.value)}
            />
          </Field>

          <Field
            label={formCopy.node}
            htmlFor="direct-ip-node"
            error={nodeError}
            hint={nodeOptions.length > 0 ? formCopy.nodeOptionsHint : formCopy.nodeFreeHint}
            className="sm:col-span-2"
          >
            {nodeOptions.length > 0 ? (
              <Select
                id="direct-ip-node"
                value={form.node}
                disabled={disabled}
                onChange={(event) => update('node', event.target.value)}
              >
                <option value="">{formCopy.nodeNoneOption}</option>
                {nodeOptions.map((node) => (
                  <option key={node} value={node}>
                    {node}
                  </option>
                ))}
              </Select>
            ) : (
              <TextInput
                id="direct-ip-node"
                value={form.node}
                placeholder={formCopy.nodeFreePlaceholder}
                autoComplete="off"
                invalid={Boolean(nodeError)}
                disabled={disabled}
                onChange={(event) => update('node', event.target.value)}
              />
            )}
          </Field>

          <Field
            label={formCopy.note}
            htmlFor="direct-ip-note"
            error={noteError}
            hint={
              <>
                {formCopy.noteHint} · {formCopy.noteCount(runeLength(form.note))}
              </>
            }
            className="sm:col-span-2"
          >
            <TextArea
              id="direct-ip-note"
              rows={3}
              value={form.note}
              placeholder={formCopy.notePlaceholder}
              invalid={Boolean(noteError)}
              disabled={disabled}
              onChange={(event) => update('note', event.target.value)}
            />
          </Field>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button type="submit" loading={mutation.isPending} disabled={!canApply}>
            {mutation.isPending ? formCopy.submitting : formCopy.submit}
          </Button>
        </div>
      </form>
    </Section>
  )
}
