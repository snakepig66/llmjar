/**
 * 运营后台 · 广告订单审核抽屉。
 *
 * 待审核订单可查看完整素材（安全 URL 才渲染图片/链接）、填写可选拒绝原因
 * （≤500 字符），通过或拒绝前都先经 ConfirmDialog 确认；通过 POST approve
 * 发布素材并开始计时，拒绝 POST reject 并全额退款。成功后刷新状态/订单，
 * 通过还会刷新公开侧栏广告缓存与侧栏广告配置页缓存。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import { Button, Drawer, Tag, useToast } from '@/ui'
import {
  AD_SLOT_MAX_REJECT_REASON_RUNES,
  adOrderStatusTone,
  adSlotTitle,
  adTextLength,
} from '@/features/ads/ad-slots'
import { AdMaterialsView } from '@/features/ads/AdMaterialsView'

import {
  ADMIN_AD_SLOTS_QUERY_PREFIX,
  approveAdOrder,
  rejectAdOrder,
  type AdOrderAdminView,
} from './ad-slots-api'
import {
  ConfirmDialog,
  Field,
  TextArea,
} from './components'
import { adminErrorMessage } from './errors'

const page = copy.pages.adminAdSlots
const drawer = page.drawer
const statusLabels = page.orders.status as Record<string, string>

export interface AdOrderReviewDrawerProps {
  order: AdOrderAdminView
  onClose: () => void
}

export function AdOrderReviewDrawer(props: AdOrderReviewDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const order = props.order
  const pending = order.status === 'pending_review'
  const [note, setNote] = useState('')
  const [noteError, setNoteError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'approve' | 'reject' | null>(null)

  const approve = useMutation({
    mutationFn: () => approveAdOrder(order.id),
    onSuccess: async () => {
      toast.show({ title: drawer.toast.approved, tone: 'success' })
      setConfirm(null)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ADMIN_AD_SLOTS_QUERY_PREFIX }),
        queryClient.invalidateQueries({ queryKey: ['sidebar-ads'] }),
        queryClient.invalidateQueries({ queryKey: ['admin', 'sidebar-ads'] }),
      ])
      props.onClose()
    },
    onError: (error) => {
      setConfirm(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const reject = useMutation({
    mutationFn: (reason: string) => rejectAdOrder(order.id, reason),
    onSuccess: async () => {
      toast.show({ title: drawer.toast.rejected, tone: 'success' })
      setConfirm(null)
      await queryClient.invalidateQueries({ queryKey: ADMIN_AD_SLOTS_QUERY_PREFIX })
      props.onClose()
    },
    onError: (error) => {
      setConfirm(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const mutating = approve.isPending || reject.isPending

  function requestApprove() {
    if (mutating) return
    setNoteError(null)
    setConfirm('approve')
  }

  function requestReject() {
    if (mutating) return
    if (adTextLength(note.trim()) > AD_SLOT_MAX_REJECT_REASON_RUNES) {
      setNoteError(drawer.rejectNoteTooLong)
      return
    }
    setNoteError(null)
    setConfirm('reject')
  }

  function confirmAction() {
    if (mutating) return
    if (confirm === 'approve') approve.mutate()
    else if (confirm === 'reject') reject.mutate(note.trim())
  }

  function closeConfirm() {
    if (!mutating) setConfirm(null)
  }

  const statusLabel = statusLabels[order.status] ?? order.status
  const kindLabel =
    order.kind === 'image' ? page.orders.kind.image : page.orders.kind.text
  const rows: { label: string; value: ReactNode }[] = [
    {
      label: drawer.fields.user,
      value: order.username?.trim()
        ? page.slots.owner(order.username.trim(), order.user_id)
        : page.slots.unknownOwner(order.user_id),
    },
    {
      label: drawer.fields.slot,
      value: `${adSlotTitle(order.slot_key)} · ${kindLabel}`,
    },
    { label: drawer.fields.days, value: String(order.days) },
    { label: drawer.fields.total, value: formatYuan(order.total_micro) },
    {
      label: drawer.fields.status,
      value: (
        <Tag tone={adOrderStatusTone(order.status)} dot>
          {statusLabel}
        </Tag>
      ),
    },
    { label: drawer.fields.createdAt, value: formatDateTime(order.created_at) },
  ]
  if (order.starts_at > 0) {
    rows.push({
      label: drawer.fields.startsAt,
      value: formatDateTime(order.starts_at),
    })
  }
  if (order.expires_at > 0) {
    rows.push({
      label: drawer.fields.expiresAt,
      value: formatDateTime(order.expires_at),
    })
  }
  if (order.reviewed_at > 0) {
    rows.push({
      label: drawer.fields.reviewedAt,
      value: formatDateTime(order.reviewed_at),
    })
  }
  if (order.reject_reason.trim()) {
    rows.push({
      label: drawer.fields.rejectReason,
      value: <span className="text-danger">{order.reject_reason.trim()}</span>,
    })
  }

  return (
    <>
      <Drawer
        open
        onOpenChange={(next) => {
          if (!next && !mutating) props.onClose()
        }}
        title={pending ? drawer.reviewTitle(order.id) : drawer.viewTitle(order.id)}
        description={drawer.lead}
        width="lg"
        footer={
          pending ? (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-4">
              <Button
                variant="secondary"
                disabled={mutating}
                onClick={props.onClose}
              >
                {drawer.close}
              </Button>
              <Button
                variant="danger"
                loading={reject.isPending}
                disabled={mutating}
                onClick={requestReject}
              >
                {drawer.reject}
              </Button>
              <Button
                loading={approve.isPending}
                disabled={mutating}
                onClick={requestApprove}
              >
                {drawer.approve}
              </Button>
            </div>
          ) : (
            <div className="flex justify-end border-t border-line px-5 py-4">
              <Button variant="secondary" onClick={props.onClose}>
                {drawer.close}
              </Button>
            </div>
          )
        }
      >
        <div className="space-y-5">
          <dl className="glass-inset grid gap-3 px-4 py-3 sm:grid-cols-2">
            {rows.map((row) => (
              <div key={row.label} className="min-w-0">
                <dt className="text-caption text-ink-3">{row.label}</dt>
                <dd className="mt-0.5 text-meta leading-5 text-ink">{row.value}</dd>
              </div>
            ))}
          </dl>

          <section className="min-w-0">
            <h3 className="mb-2 text-meta font-medium text-ink">
              {drawer.materials}
            </h3>
            <AdMaterialsView
              kind={order.kind}
              imageUrl={order.image_url}
              targetUrl={order.target_url}
              text={order.text}
              labels={drawer.materialsLabels}
            />
          </section>

          {pending ? (
            <Field
              label={drawer.rejectNote}
              htmlFor="ad-order-reject-note"
              error={noteError}
              hint={
                <span className="tabular-nums">
                  {drawer.rejectNoteCount(adTextLength(note))}
                </span>
              }
            >
              <TextArea
                id="ad-order-reject-note"
                rows={4}
                value={note}
                placeholder={drawer.rejectNotePlaceholder}
                invalid={Boolean(noteError)}
                disabled={mutating}
                onChange={(event) => {
                  setNote(event.target.value)
                  if (noteError) setNoteError(null)
                }}
              />
            </Field>
          ) : null}
        </div>
      </Drawer>

      <ConfirmDialog
        open={confirm === 'approve'}
        title={drawer.approveConfirm.title(order.id)}
        description={drawer.approveConfirm.description}
        confirmLabel={drawer.approveConfirm.confirm}
        tone="primary"
        loading={approve.isPending}
        onConfirm={confirmAction}
        onClose={closeConfirm}
      />
      <ConfirmDialog
        open={confirm === 'reject'}
        title={drawer.rejectConfirm.title(order.id)}
        description={drawer.rejectConfirm.description(formatYuan(order.total_micro))}
        confirmLabel={drawer.rejectConfirm.confirm}
        loading={reject.isPending}
        onConfirm={confirmAction}
        onClose={closeConfirm}
      />
    </>
  )
}
