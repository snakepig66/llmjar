/**
 * 运营后台 · 拒绝开票申请弹窗。
 *
 * 拒绝原因可选（trim 后最多 500 个字符），会展示给申请人；拒绝会释放该申请
 * 占用的可开票额度。弹窗先校验长度再提交；成功 toast、失效全部 ['invoices']
 * 查询并关闭。409/404 表示申请状态已变化，提示后关闭并刷新；其余错误在弹窗
 * 内展示。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { ConfirmDialog, useToast } from '@/ui'
import { INVOICE_QUERY_PREFIX } from '@/features/invoices/api'
import { formatCents, formatTaxRatePercent } from '@/features/invoices/money'
import type { InvoiceAdminRequest } from '@/features/invoices/types'
import { validateInvoiceRejectForm } from '@/features/invoices/validation'

import { rejectAdminInvoiceRequest } from './invoices-api'
import { Field, Notice, TextArea } from './components'
import { adminErrorMessage } from './errors'

const review = copy.pages.adminInvoices.review
const dialog = review.rejectDialog
const shared = copy.pages.invoiceCommon

export interface InvoiceRejectDialogProps {
  target: InvoiceAdminRequest
  onClose: () => void
}

export function InvoiceRejectDialog(props: InvoiceRejectDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const target = props.target
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (value: string) => rejectAdminInvoiceRequest(target.id, value),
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
    const result = validateInvoiceRejectForm(note)
    if (!result.payload) {
      setNoteError(result.error)
      return
    }
    setNoteError(null)
    setSubmitError(null)
    mutation.mutate(result.payload.note)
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
      tone="danger"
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
              {review.summary.amount} {formatCents(target.amount_cents)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.title}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words text-meta leading-5 text-ink">
              {target.title}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-caption text-ink-3">{review.summary.note}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
              {target.note.trim() || empty}
            </dd>
          </div>
        </dl>

        <Field
          label={dialog.note}
          htmlFor="invoice-reject-note"
          hint={dialog.noteHint}
          error={noteError}
        >
          <TextArea
            id="invoice-reject-note"
            rows={3}
            value={note}
            placeholder={dialog.notePlaceholder}
            invalid={Boolean(noteError)}
            disabled={mutation.isPending}
            onChange={(event) => {
              setNote(event.target.value)
              setNoteError(null)
              setSubmitError(null)
            }}
          />
        </Field>

        {submitError ? <Notice tone="warning" title={submitError} /> : null}
      </div>
    </ConfirmDialog>
  )
}
