/**
 * 运营后台 · SC 商店商品新建/编辑抽屉。
 *
 * 编辑时预填已有字段；提交前按后端规则校验名称、说明、价格、库存、排序、
 * 图片地址与上架状态，错误按字段展示。新建走 POST，编辑走 PUT 全量字段；
 * 成功后 toast、失效商品列表并关闭。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { Drawer, SaveBar, Switch, useToast } from '@/ui'

import {
  ADMIN_SC_ITEMS_QUERY_KEY,
  createSCShopItem,
  scShopItemFormFromItem,
  updateSCShopItem,
  validateSCShopItemForm,
  type SCShopItemFieldErrors,
  type SCShopItemFormState,
  type SCShopItemPayload,
} from './sc-shop-api'
import {
  Field,
  TextArea,
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'
import type { SCShopItem } from '@/features/sc/sc'

const page = copy.pages.adminScShop
const formCopy = page.itemForm

export interface ScShopItemDrawerProps {
  /** null 表示新建；传入商品时为编辑。 */
  item: SCShopItem | null
  onClose: () => void
}

export function ScShopItemDrawer(props: ScShopItemDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const initial = scShopItemFormFromItem(props.item)
  const [form, setForm] = useState<SCShopItemFormState>(initial)
  const [baseline] = useState<SCShopItemFormState>(initial)
  const [errors, setErrors] = useState<SCShopItemFieldErrors>({})

  const mutation = useMutation({
    mutationFn: (payload: SCShopItemPayload) =>
      props.item
        ? updateSCShopItem(props.item.id, payload)
        : createSCShopItem(payload),
    onSuccess: async () => {
      toast.show({
        title: props.item ? page.items.toast.updated : page.items.toast.created,
        tone: 'success',
      })
      await queryClient.invalidateQueries({ queryKey: ADMIN_SC_ITEMS_QUERY_KEY })
      props.onClose()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function update(patch: Partial<SCShopItemFormState>) {
    setForm((current) => ({ ...current, ...patch }))
    setErrors((current) => {
      let changed = false
      const next = { ...current }
      for (const key of Object.keys(patch)) {
        if (key in next) {
          delete next[key as keyof SCShopItemFieldErrors]
          changed = true
        }
      }
      return changed ? next : current
    })
  }

  function handleReset() {
    if (mutation.isPending) return
    setForm(baseline)
    setErrors({})
  }

  function handleSave() {
    if (mutation.isPending) return
    const result = validateSCShopItemForm(form)
    if (!result.payload) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    mutation.mutate(result.payload)
  }

  const dirty = JSON.stringify(form) !== JSON.stringify(baseline)

  return (
    <Drawer
      open
      onOpenChange={(next) => {
        if (!next && !mutation.isPending) props.onClose()
      }}
      title={props.item ? formCopy.editTitle(props.item.name) : formCopy.createTitle}
      description={formCopy.lead}
      width="lg"
      footer={
        <SaveBar
          dirty={dirty}
          saving={mutation.isPending}
          onSave={handleSave}
          onCancel={handleReset}
          saveLabel={formCopy.save}
        />
      }
    >
      <form
        id="sc-shop-item-form"
        noValidate
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault()
          handleSave()
        }}
      >
        <Field
          label={formCopy.name}
          htmlFor="sc-item-name"
          hint={formCopy.nameHint}
          error={errors.name}
        >
          <TextInput
            id="sc-item-name"
            value={form.name}
            invalid={Boolean(errors.name)}
            disabled={mutation.isPending}
            onChange={(event) => update({ name: event.target.value })}
          />
        </Field>
        <Field
          label={formCopy.description}
          htmlFor="sc-item-description"
          hint={formCopy.descriptionHint}
          error={errors.description}
        >
          <TextArea
            id="sc-item-description"
            rows={3}
            value={form.description}
            invalid={Boolean(errors.description)}
            disabled={mutation.isPending}
            onChange={(event) => update({ description: event.target.value })}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label={formCopy.price}
            htmlFor="sc-item-price"
            hint={formCopy.priceHint}
            error={errors.price}
          >
            <TextInput
              id="sc-item-price"
              value={form.price}
              inputMode="numeric"
              invalid={Boolean(errors.price)}
              disabled={mutation.isPending}
              onChange={(event) => update({ price: event.target.value })}
            />
          </Field>
          <Field
            label={formCopy.stock}
            htmlFor="sc-item-stock"
            hint={formCopy.stockHint}
            error={errors.stock}
          >
            <TextInput
              id="sc-item-stock"
              value={form.stock}
              inputMode="numeric"
              invalid={Boolean(errors.stock)}
              disabled={mutation.isPending}
              onChange={(event) => update({ stock: event.target.value })}
            />
          </Field>
          <Field
            label={formCopy.sortOrder}
            htmlFor="sc-item-sort-order"
            hint={formCopy.sortOrderHint}
            error={errors.sortOrder}
          >
            <TextInput
              id="sc-item-sort-order"
              value={form.sortOrder}
              inputMode="numeric"
              invalid={Boolean(errors.sortOrder)}
              disabled={mutation.isPending}
              onChange={(event) => update({ sortOrder: event.target.value })}
            />
          </Field>
          <Field
            label={formCopy.imageUrl}
            htmlFor="sc-item-image-url"
            hint={formCopy.imageUrlHint}
            error={errors.imageUrl}
          >
            <TextInput
              id="sc-item-image-url"
              value={form.imageUrl}
              invalid={Boolean(errors.imageUrl)}
              disabled={mutation.isPending}
              placeholder={formCopy.imageUrlPlaceholder}
              onChange={(event) => update({ imageUrl: event.target.value })}
            />
          </Field>
          <Field
            label={formCopy.medalCode}
            htmlFor="sc-item-medal-code"
            hint={formCopy.medalCodeHint}
            error={errors.medalCode}
          >
            <TextInput
              id="sc-item-medal-code"
              mono
              value={form.medalCode}
              invalid={Boolean(errors.medalCode)}
              disabled={mutation.isPending}
              placeholder={formCopy.medalCodePlaceholder}
              onChange={(event) => update({ medalCode: event.target.value })}
            />
          </Field>
        </div>
        <Switch
          checked={form.enabled}
          disabled={mutation.isPending}
          label={formCopy.enabled}
          description={formCopy.enabledHint}
          onCheckedChange={(enabled) => update({ enabled })}
        />
      </form>
    </Drawer>
  )
}
