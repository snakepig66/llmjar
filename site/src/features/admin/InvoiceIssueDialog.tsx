/**
 * 运营后台 · 开票弹窗。
 *
 * 发票号必填（trim 后 1..100 个字符，全局不可重复）；管理员备注可选，填写后
 * 覆盖申请人原备注，留空保留原备注。确认后申请变为已开具、占用额度不释放；
 * 本操作仅记录结果，不生成发票文件、不发送邮件。成功 toast、失效全部
 * ['invoices'] 查询并关闭弹窗；409/404 表示申请状态或发票号已变化，提示后
 * 关闭并刷新列表；其余错误（如发票号校验）在弹窗内展示供修正。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { ConfirmDialog, useToast } from '@/ui'
import { INVOICE_QUERY_PREFIX } from '@/features/invoices/api'
import { formatCents, formatTaxRatePercent } from '@/features/invoices/money'
import type { InvoiceAdminRequest } from '@/features/invoices/types'
import { validateInvoiceIssueForm } from '@/features/invoices/validation'

import { issueAdminInvoiceRequest } from './invoices-api'
import { Field, Notice, TextArea, TextInput } from './components'
import { adminErrorMessage } from './errors'

const review = copy.pages.adminInvoices.review
const dialog = review.issueDialog
const shared = copy.pages.invoiceCommon

export interface InvoiceIssueDialogProps {
  target: InvoiceAdminRequest
  onClose: () => void
}

export function InvoiceIssueDialog(props: InvoiceIssueDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const target = props.target
  const [invoiceNo, setInvoiceNo] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<{ invoiceNo?: string; note?: string }>({})
  const [submitError, setSubmitError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (input: { invoice_no: string; note: string }) =>
      issueAdminInvoiceRequest(target.id, input),
    onSuccess: async () => {
      toast.show({ title: dialog.toast, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: INVOICE_QUERY_PREFIX })
      props.onClose()
    },
    onError: (error) => {
      const message = adminErrorMessage(error)
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        toast.show({ title: message, tone: 'error' })
        void queryClient.invalidateQueries({ queryKey: INVOICE_QUERY_PREFIX })
        props.onClose()
        return
      }
      setSubmitError(message)
    },
  })

  function handleConfirm() {
    if (mutation.isPending) return
    const result = validateInvoiceIssueForm(invoiceNo, note)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setSubmitError(null)
    mutation.mutate(result.payload)
  }

  const applicant = target.username.trim() || shared.applicantFallback(target.user_id)
  const empty = copy.common.none

  return (
    <ConfirmDialog
      open
      title={dialog.title(target.id)}
      description={dialog.description}
      confirmLabel={dialog.confirm}
      cancelLabel={copy.common.cancel}
      tone="primary"
      loading={mutation.isPending}
      onConfirm={handleConfirm}
      onClose={() => {
        if (!mutation.isPending) props.onClose()
      }}
    >
      <div className="space-y-4">
        <dl className="glass-inset grid gap-3 px-4 py-3 sm:grid-cols-3">
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.applicant}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {applicant}
              <span className="ml-1 tabular-nums text-caption text-ink-3">
                {review.applicantMeta(target.user_id)}
              </span>
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.kind}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {target.kind_name}
            </dd>
            <dd className="mt-0.5 text-caption text-ink-3">
              {review.kindMeta(target.kind, formatTaxRatePercent(target.tax_rate_bps))}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.face}</dt>
            <dd className="mt-0.5 tabular-nums text-meta leading-5 text-ink">
              {formatCents(target.face_amount_cents)}
            </dd>
            <dd className="mt-0.5 tabular-nums text-caption text-ink-3">
              {review.summary.amount} {formatCents(target.amount_cents)} · {review.summary.tax}{' '}
              {formatCents(target.tax_cents)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.title}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words text-meta leading-5 text-ink">
              {target.title}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.taxNo}</dt>
            <dd className="mt-0.5 break-all text-meta leading-5 text-ink">
              {target.tax_no.trim() || empty}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.email}</dt>
            <dd className="mt-0.5 break-all text-meta leading-5 text-ink">
              {target.email.trim() || empty}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-3">
            <dt className="text-caption text-ink-3">{review.summary.note}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
              {target.note.trim() || empty}
            </dd>
          </div>
        </dl>

        <Field
          label={dialog.invoiceNo}
          htmlFor="invoice-issue-no"
          hint={dialog.invoiceNoHint}
          error={errors.invoiceNo}
        >
          <TextInput
            id="invoice-issue-no"
            value={invoiceNo}
            placeholder={dialog.invoiceNoPlaceholder}
            autoComplete="off"
            spellCheck={false}
            mono
            invalid={Boolean(errors.invoiceNo)}
            disabled={mutation.isPending}
            onChange={(event) => {
              setInvoiceNo(event.target.value)
              setErrors((current) => {
                if (!('invoiceNo' in current)) return current
                const next = { ...current }
                delete next.invoiceNo
                return next
              })
              setSubmitError(null)
            }}
          />
        </Field>

        <Field
          label={dialog.note}
          htmlFor="invoice-issue-note"
          hint={dialog.noteHint}
          error={errors.note}
        >
          <TextArea
            id="invoice-issue-note"
            rows={3}
            value={note}
            placeholder={dialog.notePlaceholder}
            invalid={Boolean(errors.note)}
            disabled={mutation.isPending}
            onChange={(event) => {
              setNote(event.target.value)
              setErrors((current) => {
                if (!('note' in current)) return current
                const next = { ...current }
                delete next.note
                return next
              })
              setSubmitError(null)
            }}
          />
        </Field>

        {submitError ? <Notice tone="warning" title={submitError} /> : null}
      </div>
    </ConfirmDialog>
  )
}
