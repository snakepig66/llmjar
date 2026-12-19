/**
 * 买家控制台 · 修改待审核订单素材。
 *
 * 后端 PUT /api/user/ad-slots/orders/:id/materials 只允许本人 pending_review
 * 订单修改；素材规则与新下单一致，错误文案复用 adErrorMessage。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { Drawer, SaveBar, useToast } from '@/ui'
import { Notice } from '@/features/console/components/form'

import {
  adKindLabel,
  adSlotTitle,
  validateAdCreative,
  type AdCreativeErrors,
  type AdCreativeForm,
  type AdOrder,
  type AdOrderMaterialsPayload,
} from './ad-slots'
import { AD_SLOTS_QUERY_PREFIX, updateAdOrderMaterials } from './ad-slots-api'
import { adErrorMessage } from './errors'
import { AdCreativeFields } from './AdCreativeFields'

const page = copy.pages.consoleAds
const edit = page.edit

export interface AdMaterialsDrawerProps {
  order: AdOrder
  onClose: () => void
}

export function AdMaterialsDrawer(props: AdMaterialsDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const initialForm: AdCreativeForm = {
    imageUrl: props.order.image_url,
    targetUrl: props.order.target_url,
    text: props.order.text,
  }
  const [form, setForm] = useState<AdCreativeForm>(initialForm)
  const [errors, setErrors] = useState<AdCreativeErrors>({})
  const [submitError, setSubmitError] = useState<unknown>(null)
  const dirty = JSON.stringify(form) !== JSON.stringify(initialForm)

  const save = useMutation({
    mutationFn: (payload: AdOrderMaterialsPayload) =>
      updateAdOrderMaterials(props.order.id, payload),
    onSuccess: async () => {
      toast.show({ title: page.toast.materialsSaved, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: AD_SLOTS_QUERY_PREFIX })
      props.onClose()
    },
    onError: (error) => {
      setSubmitError(error)
      toast.show({ title: adErrorMessage(error), tone: 'error' })
    },
  })

  function updateForm(next: AdCreativeForm) {
    setForm(next)
    setErrors({})
    setSubmitError(null)
  }

  function close() {
    if (!save.isPending) props.onClose()
  }

  function handleSave() {
    if (save.isPending) return
    const result = validateAdCreative(props.order.kind, form)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setSubmitError(null)
    save.mutate(result.payload)
  }

  return (
    <Drawer
      open
      onOpenChange={(next) => {
        if (!next) close()
      }}
      title={edit.title}
      description={edit.lead}
      width="md"
      footer={
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onSave={handleSave}
          onCancel={close}
          saveLabel={edit.submit}
          savingLabel={edit.submitting}
        />
      }
    >
      <div className="space-y-5">
        {submitError !== null ? (
          <Notice tone="warning" title={adErrorMessage(submitError)}>
            {copy.common.retryHint}
          </Notice>
        ) : null}

        <div className="glass-inset px-4 py-3">
          <div className="text-caption text-ink-3">{page.columns.slot}</div>
          <div className="mt-1 text-body text-ink">
            {adSlotTitle(props.order.slot_key)} · {adKindLabel(props.order.kind)} · #
            {props.order.id}
          </div>
        </div>

        <AdCreativeFields
          kind={props.order.kind}
          value={form}
          errors={errors}
          idPrefix="ad-materials"
          disabled={save.isPending}
          onChange={updateForm}
        />
      </div>
    </Drawer>
  )
}
