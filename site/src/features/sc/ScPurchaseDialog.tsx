/**
 * SC 商店购买弹窗。
 *
 * 校验数量（1–100）、商品上下架、库存与当前余额，总价用整数乘法精确计算；
 * 提交 POST /api/user/sc-shop/purchase。成功后提示、失效 SC 相关查询并关闭；
 * 服务端 402 insufficient_sc 映射为余额不足并给出获取 SC 的入口提示。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'

import { copy } from '@/copy'
import { Button, Dialog, useToast } from '@/ui'
import { Field, Notice, TextInput } from '@/features/console/components/form'

import { SC_QUERY_PREFIX, purchaseSCShopItem } from './api'
import { isInsufficientSCError, scErrorMessage } from './errors'
import {
  formatSC,
  scStockLabel,
  validateSCPurchase,
  type SCShopItem,
} from './sc'

const page = copy.pages.consoleScShop
const purchase = page.purchase

export interface ScPurchaseDialogProps {
  item: SCShopItem
  balance: number
  onClose: () => void
}

export function ScPurchaseDialog(props: ScPurchaseDialogProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [quantity, setQuantity] = useState('1')
  const [attempted, setAttempted] = useState(false)

  const validation = validateSCPurchase(props.item, props.balance, quantity)
  const errors = attempted ? validation.errors : {}
  const quantityValue = /^\d+$/.test(quantity.trim()) ? Number(quantity.trim()) : null

  const mutation = useMutation({
    mutationFn: purchaseSCShopItem,
    onSuccess: async () => {
      toast.show({ title: purchase.success, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: SC_QUERY_PREFIX })
      props.onClose()
    },
  })

  const serverError = mutation.error ? scErrorMessage(mutation.error) : null
  const serverInsufficient = mutation.error ? isInsufficientSCError(mutation.error) : false
  const validationNotice = errors.item ?? errors.stock ?? errors.balance ?? null

  function handleQuantityChange(next: string) {
    setQuantity(next)
    setAttempted(false)
    if (mutation.error) mutation.reset()
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mutation.isPending) return
    setAttempted(true)
    if (!validation.payload) return
    mutation.mutate(validation.payload)
  }

  let totalText: string = purchase.totalPending
  if (validation.total !== null && quantityValue !== null && Number.isInteger(quantityValue)) {
    totalText = purchase.totalValue(quantityValue, formatSC(validation.total))
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !mutation.isPending) props.onClose()
      }}
      title={purchase.title(props.item.name)}
      description={purchase.lead}
      footer={
        <>
          <Button
            variant="secondary"
            disabled={mutation.isPending}
            onClick={props.onClose}
          >
            {purchase.cancel}
          </Button>
          <Button
            type="submit"
            form="sc-purchase-form"
            loading={mutation.isPending}
          >
            {mutation.isPending ? purchase.submitting : purchase.submit}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <dl className="glass-inset grid gap-3 px-4 py-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{purchase.item}</dt>
            <dd className="mt-0.5 break-words text-meta leading-5 text-ink">
              {props.item.name}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{purchase.itemStock}</dt>
            <dd className="mt-0.5 text-meta leading-5 text-ink">
              {scStockLabel(props.item.stock)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{purchase.price}</dt>
            <dd className="mt-0.5 tabular-nums text-meta leading-5 text-ink">
              {formatSC(props.item.price_sc)}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-caption text-ink-3">{purchase.balance}</dt>
            <dd className="mt-0.5 tabular-nums text-meta leading-5 text-ink">
              {formatSC(props.balance)}
            </dd>
          </div>
        </dl>

        <form id="sc-purchase-form" onSubmit={handleSubmit} noValidate>
          <Field
            label={purchase.quantity}
            htmlFor="sc-purchase-quantity"
            hint={purchase.quantityHint}
            error={errors.quantity}
          >
            <TextInput
              id="sc-purchase-quantity"
              value={quantity}
              inputMode="numeric"
              placeholder={purchase.quantityPlaceholder}
              invalid={Boolean(errors.quantity)}
              disabled={mutation.isPending}
              onChange={(event) => handleQuantityChange(event.target.value)}
            />
          </Field>
        </form>

        <div className="flex items-baseline justify-between gap-3 border-t border-line pt-4">
          <span className="text-meta font-medium text-ink">{purchase.total}</span>
          <span className="text-title font-semibold tabular-nums text-ink">
            {totalText}
          </span>
        </div>

        {validationNotice ? (
          <Notice tone="warning" title={validationNotice}>
            {errors.balance ? (
              <>
                {purchase.earnHint}{' '}
                <Link
                  to="/console/reviews"
                  className="font-medium text-brand underline-offset-4 hover:underline"
                >
                  {purchase.earnLink}
                </Link>
              </>
            ) : null}
          </Notice>
        ) : null}

        {serverError ? (
          <Notice tone="warning" title={serverError}>
            {serverInsufficient ? (
              <>
                {purchase.earnHint}{' '}
                <Link
                  to="/console/reviews"
                  className="font-medium text-brand underline-offset-4 hover:underline"
                >
                  {purchase.earnLink}
                </Link>
              </>
            ) : null}
          </Notice>
        ) : null}
      </div>
    </Dialog>
  )
}
