/**
 * 运营后台 · 拒绝申请弹窗。
 *
 * 可填写拒绝原因（trim 后最多 500 个字符，留空允许），会展示给申请人并在
 * 申请人重新提交前保留。拒绝只记录状态与原因，不自动改动渠道或模型状态；
 * 成功后 toast、失效全部 ['applications'] 查询并关闭。409/404 表示申请状态或
 * 记录已变化，提示后关闭并刷新；其余错误在弹窗内展示。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { ConfirmDialog, useToast } from '@/ui'
import { APPLICATION_QUERY_PREFIX } from '@/features/applications/api'
import {
  applicationTargetLabel,
  applicationTypeLabel,
} from '@/features/applications/labels'
import type { AdminApplication } from '@/features/applications/types'
import { validateApplicationRejectNote } from '@/features/applications/validation'

import { rejectAdminApplication } from './applications-api'
import { Field, Notice, TextArea } from './components'
import { adminErrorMessage } from './errors'

const review = copy.pages.adminApplications.review
const dialog = review.rejectDialog
const shared = copy.pages.applicationCommon

export interface ApplicationRejectDialogProps {
  target: AdminApplication
  onClose: () => void
}

export function ApplicationRejectDialog(props: ApplicationRejectDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const target = props.target
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (value: string) => rejectAdminApplication(target.id, value),
    onSuccess: async () => {
      toast.show({ title: dialog.toast, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: APPLICATION_QUERY_PREFIX })
      props.onClose()
    },
    onError: (error) => {
      const message = adminErrorMessage(error)
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        toast.show({ title: message, tone: 'error' })
        void queryClient.invalidateQueries({ queryKey: APPLICATION_QUERY_PREFIX })
        props.onClose()
        return
      }
      setSubmitError(message)
    },
  })

  function handleConfirm() {
    if (mutation.isPending) return
    const result = validateApplicationRejectNote(note)
    if (result.note === null) {
      setNoteError(result.error)
      return
    }
    setNoteError(null)
    setSubmitError(null)
    mutation.mutate(result.note)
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
        <dl className="glass-inset grid gap-3 px-4 py-3 sm:grid-cols-2">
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
            <dt className="text-caption text-ink-3">{review.summary.type}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {applicationTypeLabel(target.type)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.target}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {applicationTargetLabel(target)}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-caption text-ink-3">{review.summary.message}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
              {target.message.trim() || empty}
            </dd>
          </div>
        </dl>

        <Field
          label={dialog.note}
          htmlFor="application-reject-note"
          hint={dialog.noteHint}
          error={noteError}
        >
          <TextArea
            id="application-reject-note"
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
