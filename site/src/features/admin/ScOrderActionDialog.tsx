/**
 * 运营后台 · SC 订单完成/取消确认弹窗。
 *
 * 完成发放 POST /api/admin/sc-shop/orders/:id/fulfill，订单备注可选；
 * 取消 POST .../cancel 会在同一事务里退还 SC 并恢复有限库存，因此弹窗明确
 * 提示退款与恢复库存影响，并先校验备注长度（≤500 字符）。操作成功后 toast、
 * 失效订单与商品查询（库存可能变化）并关闭。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { Button, Dialog, useToast } from '@/ui'
import {
  SC_NOTE_MAX_RUNES,
  formatSC,
  scTextLength,
  type SCOrderAdminView,
} from '@/features/sc/sc'

import {
  ADMIN_SC_ITEMS_QUERY_KEY,
  ADMIN_SC_ORDERS_QUERY_KEY,
  cancelSCOrder,
  fulfillSCOrder,
} from './sc-shop-api'
import { Field, Notice, TextArea } from './components'
import { adminErrorMessage } from './errors'

const page = copy.pages.adminScShop
const actionCopy = page.orderAction

export type ScOrderAction = 'fulfill' | 'cancel'

export interface ScOrderActionDialogProps {
  order: SCOrderAdminView
  action: ScOrderAction
  onClose: () => void
}

export function ScOrderActionDialog(props: ScOrderActionDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const order = props.order
  const action = props.action
  const texts = actionCopy[action]
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: (noteText: string) =>
      action === 'fulfill'
        ? fulfillSCOrder(order.id, noteText)
        : cancelSCOrder(order.id, noteText),
    onSuccess: async () => {
      toast.show({ title: texts.toast, tone: 'success' })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ADMIN_SC_ORDERS_QUERY_KEY }),
        queryClient.invalidateQueries({ queryKey: ADMIN_SC_ITEMS_QUERY_KEY }),
      ])
      props.onClose()
    },
    onError: (error) => {
      setSubmitError(adminErrorMessage(error))
    },
  })

  function handleConfirm() {
    if (mutation.isPending) return
    const trimmed = note.trim()
    if (scTextLength(trimmed) > SC_NOTE_MAX_RUNES) {
      setNoteError(actionCopy.noteTooLong)
      return
    }
    setNoteError(null)
    setSubmitError(null)
    mutation.mutate(trimmed)
  }

  const description =
    action === 'cancel'
      ? actionCopy.cancel.description(formatSC(order.total_sc))
      : actionCopy.fulfill.description
  const userLabel = order.username?.trim()
    ? `${order.username.trim()} (#${order.user_id})`
    : `#${order.user_id}`

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !mutation.isPending) props.onClose()
      }}
      title={texts.title(order.id)}
      description={description}
      footer={
        <>
          <Button
            variant="secondary"
            disabled={mutation.isPending}
            onClick={props.onClose}
          >
            {actionCopy.cancelAction}
          </Button>
          <Button
            variant={action === 'cancel' ? 'danger' : 'primary'}
            loading={mutation.isPending}
            onClick={handleConfirm}
          >
            {texts.confirm}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <dl className="glass-inset grid gap-3 px-4 py-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{actionCopy.summary.order}</dt>
            <dd className="mt-0.5 tabular-nums text-meta leading-5 text-ink">
              #{order.id}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{actionCopy.summary.user}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {userLabel}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{actionCopy.summary.item}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {order.item_name_snapshot}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{actionCopy.summary.quantity}</dt>
            <dd className="mt-0.5 text-meta leading-5 text-ink">{order.quantity}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{actionCopy.summary.total}</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-meta leading-5 text-ink">
              {formatSC(order.total_sc)}
            </dd>
          </div>
        </dl>

        <Field
          label={actionCopy.note}
          htmlFor="sc-order-action-note"
          hint={actionCopy.noteHint}
          error={noteError}
        >
          <TextArea
            id="sc-order-action-note"
            rows={3}
            value={note}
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
    </Dialog>
  )
}
