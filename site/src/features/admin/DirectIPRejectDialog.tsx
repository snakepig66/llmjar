/**
 * 运营后台 · IP 直连申请拒绝弹窗。
 *
 * 拒绝原因可选（trim 后最多 500 个字符），会展示给申请人；拒绝会释放地址
 * 占用。弹窗先校验长度再提交；成功 toast、失效 IP 直连查询并关闭。409/404
 * 表示申请状态已变化，提示后关闭并刷新；其余错误在弹窗内展示。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { ConfirmDialog, useToast } from '@/ui'
import { DIRECT_IP_QUERY_PREFIX } from '@/features/direct-ip/api'
import { directIPKindLabel } from '@/features/direct-ip/labels'
import type { DirectIPAdminApplication } from '@/features/direct-ip/types'

import {
  rejectAdminDirectIPApplication,
  validateDirectIPRejectReason,
} from './direct-ip-api'
import { Field, Notice, TextArea } from './components'
import { adminErrorMessage } from './errors'

const review = copy.pages.adminDirectIp.review
const dialog = review.rejectDialog
const shared = copy.pages.directIpCommon

export interface DirectIPRejectDialogProps {
  target: DirectIPAdminApplication
  onClose: () => void
}

export function DirectIPRejectDialog(props: DirectIPRejectDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const target = props.target
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (value: string) => rejectAdminDirectIPApplication(target.id, value),
    onSuccess: async () => {
      toast.show({ title: dialog.toast, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: DIRECT_IP_QUERY_PREFIX })
      props.onClose()
    },
    onError: (error) => {
      const message = adminErrorMessage(error)
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        toast.show({ title: message, tone: 'error' })
        void queryClient.invalidateQueries({ queryKey: DIRECT_IP_QUERY_PREFIX })
        props.onClose()
        return
      }
      setSubmitError(message)
    },
  })

  function handleConfirm() {
    if (mutation.isPending) return
    const error = validateDirectIPRejectReason(note)
    if (error) {
      setNoteError(error)
      return
    }
    setNoteError(null)
    setSubmitError(null)
    mutation.mutate(note.trim())
  }

  const applicant = target.username.trim() || shared.applicantFallback(target.user_id)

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
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">{applicant}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.kind}</dt>
            <dd className="mt-0.5 text-meta leading-5 text-ink">
              {directIPKindLabel(target.kind)}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-caption text-ink-3">{review.summary.address}</dt>
            <dd className="mt-0.5 break-all font-mono text-meta leading-5 text-ink">
              {target.address}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{review.summary.requestedNode}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {target.node || shared.nodeNone}
            </dd>
          </div>
        </dl>

        <Field
          label={dialog.note}
          htmlFor="direct-ip-reject-note"
          hint={dialog.noteHint}
          error={noteError}
        >
          <TextArea
            id="direct-ip-reject-note"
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
