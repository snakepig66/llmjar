import type { ReactNode } from 'react'

import { copy } from '@/copy'
import { Button, Dialog, Segmented } from '@/ui'

import {
  formatPlanDuration,
  formatPlanPrice,
  formatPlanQuota,
  type SubscriptionPlan,
} from '../subscription'
import {
  hasExternalSubscriptionMethods,
  type SubscriptionPaymentMethod,
} from '../subscription-payment'

import { Notice } from './form'

const page = copy.pages.consoleWallet.subscription

export interface SubscriptionPurchaseDialogProps {
  plan: SubscriptionPlan | null
  /** Payment options for the plan; the balance option comes first when allowed. */
  methods: SubscriptionPaymentMethod[]
  selectedMethodId: string
  onSelectMethod: (methodId: string) => void
  error: string
  purchasing: boolean
  onClose: () => void
  onConfirm: () => void
}

/**
 * Confirm the purchase and choose how to pay: wallet balance (immediate
 * deduction) or any configured online gateway (redirect to its payment page).
 */
export function SubscriptionPurchaseDialog(props: SubscriptionPurchaseDialogProps) {
  const plan = props.plan
  const title = plan ? plan.title || page.planFallback(plan.id) : ''
  const selected =
    props.methods.find((method) => method.id === props.selectedMethodId) ??
    props.methods[0]
  const external = hasExternalSubscriptionMethods(props.methods)
  const payingWithBalance = selected?.kind === 'balance' || !selected
  let buttonLabel: string
  if (props.purchasing) {
    buttonLabel = payingWithBalance ? page.buying : page.paying
  } else {
    buttonLabel = payingWithBalance ? page.buyConfirm : page.payConfirm
  }
  let notice: ReactNode = null
  if (plan && payingWithBalance) {
    notice = <Notice tone="warning">{page.buyWarning(formatPlanPrice(plan))}</Notice>
  } else if (selected) {
    notice = <Notice tone="brand">{page.payNotice(selected.label)}</Notice>
  }

  return (
    <Dialog
      open={plan !== null}
      onOpenChange={(open) => {
        if (!open && !props.purchasing) props.onClose()
      }}
      title={external ? page.payTitle : page.buyTitle}
      description={external ? page.payLead : page.buyLead}
      footer={
        <>
          <Button variant="secondary" disabled={props.purchasing} onClick={props.onClose}>
            {copy.pages.consoleShared.cancel}
          </Button>
          <Button
            loading={props.purchasing}
            disabled={!selected}
            onClick={props.onConfirm}
          >
            {buttonLabel}
          </Button>
        </>
      }
    >
      {plan ? (
        <div className="space-y-4">
          <div className="rounded-lg bg-bg-soft px-3.5 py-3 text-meta leading-6 text-ink-2">
            <div className="text-body font-semibold text-ink">{title}</div>
            <div className="mt-1.5">{page.buyPrice(formatPlanPrice(plan))}</div>
            <div>{page.buyQuota(formatPlanQuota(plan.total_amount))}</div>
            <div>{page.buyDuration(formatPlanDuration(plan))}</div>
          </div>

          {external ? (
            <div>
              <div className="mb-2 text-body font-medium text-ink">
                {page.payment.title}
              </div>
              {props.methods.length > 1 ? (
                <Segmented
                  ariaLabel={page.payment.title}
                  className="flex flex-wrap"
                  options={props.methods.map((method) => ({
                    value: method.id,
                    label: method.label,
                  }))}
                  value={selected?.id ?? ''}
                  disabled={props.purchasing}
                  onChange={props.onSelectMethod}
                />
              ) : (
                <p className="text-meta leading-5 text-ink-2">
                  {selected ? page.payment.selected(selected.label) : null}
                </p>
              )}
              <p className="mt-1.5 text-meta leading-5 text-ink-3">
                {payingWithBalance
                  ? page.payment.balanceHint
                  : page.payment.externalHint}
              </p>
            </div>
          ) : null}

          {notice}

          {props.error ? (
            <p role="alert" className="text-meta leading-5 text-danger">
              {props.error}
            </p>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}
