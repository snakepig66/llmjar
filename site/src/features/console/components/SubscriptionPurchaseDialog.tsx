import { copy } from '@/copy'
import { Button, Dialog } from '@/ui'

import {
  formatPlanDuration,
  formatPlanPrice,
  formatPlanQuota,
  type SubscriptionPlan,
} from '../subscription'

import { Notice } from './form'

const page = copy.pages.consoleWallet.subscription

export interface SubscriptionPurchaseDialogProps {
  plan: SubscriptionPlan | null
  error: string
  purchasing: boolean
  onClose: () => void
  onConfirm: () => void
}

/** Confirm a balance purchase before deducting the wallet quota. */
export function SubscriptionPurchaseDialog(props: SubscriptionPurchaseDialogProps) {
  const plan = props.plan
  const title = plan ? plan.title || page.planFallback(plan.id) : ''

  return (
    <Dialog
      open={plan !== null}
      onOpenChange={(open) => {
        if (!open && !props.purchasing) props.onClose()
      }}
      title={page.buyTitle}
      description={page.buyLead}
      footer={
        <>
          <Button variant="secondary" disabled={props.purchasing} onClick={props.onClose}>
            {copy.pages.consoleShared.cancel}
          </Button>
          <Button loading={props.purchasing} onClick={props.onConfirm}>
            {props.purchasing ? page.buying : page.buyConfirm}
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

          <Notice tone="warning">{page.buyWarning(formatPlanPrice(plan))}</Notice>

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
