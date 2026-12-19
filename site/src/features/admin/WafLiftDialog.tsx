/**
 * 运营后台 · 解除 IP 封禁确认弹窗（POST /api/admin/waf/bans/:id/lift）。
 *
 * 仅 active 记录可解除；确认后该 IP 立即恢复访问 /api 与 /v1。409（非 active）
 * 与 404 表示记录状态已变化，toast 后刷新列表并关闭；其余错误在弹窗内展示。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { formatDateTime } from '@/lib/time'
import { ConfirmDialog, useToast } from '@/ui'

import {
  ADMIN_WAF_QUERY_PREFIX,
  liftAdminWafBan,
  type WafBan,
} from './waf-api'
import { Notice } from './components'
import { adminErrorMessage } from './errors'

const dialog = copy.pages.adminWaf.bans.liftDialog

export interface WafLiftDialogProps {
  target: WafBan
  onClose: () => void
}

export function WafLiftDialog(props: WafLiftDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const target = props.target
  const [submitError, setSubmitError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => liftAdminWafBan(target.id),
    onSuccess: async () => {
      toast.show({ title: dialog.toast, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: ADMIN_WAF_QUERY_PREFIX })
      props.onClose()
    },
    onError: (error) => {
      const message = adminErrorMessage(error)
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        toast.show({ title: message, tone: 'error' })
        void queryClient.invalidateQueries({ queryKey: ADMIN_WAF_QUERY_PREFIX })
        props.onClose()
        return
      }
      setSubmitError(message)
    },
  })

  return (
    <ConfirmDialog
      open
      title={dialog.title(target.id)}
      description={dialog.description}
      confirmLabel={dialog.confirm}
      cancelLabel={copy.common.cancel}
      tone="primary"
      loading={mutation.isPending}
      onConfirm={() => {
        if (mutation.isPending) return
        setSubmitError(null)
        mutation.mutate()
      }}
      onClose={() => {
        if (!mutation.isPending) props.onClose()
      }}
    >
      <div className="space-y-4">
        <dl className="glass-inset grid gap-3 px-4 py-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{dialog.summary.ip}</dt>
            <dd className="mt-0.5 break-all font-mono text-meta leading-5 text-ink">
              {target.ip}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{dialog.summary.expiresAt}</dt>
            <dd className="mt-0.5 tabular-nums text-meta leading-5 text-ink">
              {formatDateTime(target.expires_at)}
            </dd>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-caption text-ink-3">{dialog.summary.reason}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {target.reason.trim() || copy.common.none}
            </dd>
          </div>
        </dl>
        {submitError ? <Notice tone="warning" title={submitError} /> : null}
      </div>
    </ConfirmDialog>
  )
}
