/**
 * 运营后台 · IP 直连申请通过弹窗。
 *
 * 通过前展示申请人、类型、地址与申请节点；可留空保留申请节点，也可覆盖为
 * 当前配置的节点选项之一（node_options 为空时允许自由填写 1..50 可打印字符）。
 * 后端只记录审核结果，不调用外部防火墙；成功后 toast、失效全部 IP 直连查询
 * 并关闭弹窗。409/404 表示申请状态已变化，提示后关闭并刷新列表；其余错误
 *（如节点不在选项内）在弹窗内展示供修正。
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
  approveAdminDirectIPApplication,
  validateDirectIPApprovalNode,
} from './direct-ip-api'
import { Field, Notice, Select, TextInput } from './components'
import { adminErrorMessage } from './errors'

const review = copy.pages.adminDirectIp.review
const dialog = review.approveDialog
const shared = copy.pages.directIpCommon

export interface DirectIPApproveDialogProps {
  target: DirectIPAdminApplication
  nodeOptions: readonly string[]
  onClose: () => void
}

export function DirectIPApproveDialog(props: DirectIPApproveDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const target = props.target
  const options = props.nodeOptions
  const [node, setNode] = useState('')
  const [nodeError, setNodeError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (value: string) => approveAdminDirectIPApplication(target.id, value),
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
    const result = validateDirectIPApprovalNode(node, target.node, options)
    if (result.error) {
      setNodeError(result.error)
      return
    }
    setNodeError(null)
    setSubmitError(null)
    mutation.mutate(result.node)
  }

  const applicant = target.username.trim() || shared.applicantFallback(target.user_id)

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
          label={dialog.nodeLabel}
          htmlFor="direct-ip-approve-node"
          hint={options.length > 0 ? dialog.nodeOptionsHint : dialog.nodeFreeHint}
          error={nodeError}
        >
          {options.length > 0 ? (
            <Select
              id="direct-ip-approve-node"
              value={node}
              disabled={mutation.isPending}
              onChange={(event) => {
                setNode(event.target.value)
                setNodeError(null)
                setSubmitError(null)
              }}
            >
              <option value="">{dialog.keepNode(target.node)}</option>
              {options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </Select>
          ) : (
            <TextInput
              id="direct-ip-approve-node"
              value={node}
              placeholder={dialog.nodeFreePlaceholder}
              autoComplete="off"
              invalid={Boolean(nodeError)}
              disabled={mutation.isPending}
              onChange={(event) => {
                setNode(event.target.value)
                setNodeError(null)
                setSubmitError(null)
              }}
            />
          )}
        </Field>

        {submitError ? <Notice tone="warning" title={submitError} /> : null}
      </div>
    </ConfirmDialog>
  )
}
