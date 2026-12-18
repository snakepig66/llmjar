import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { assignWindowLocation } from '@/lib/navigation'
import { Empty, useToast } from '@/ui'

import { topupInfoQuery } from '../api'
import {
  normalizeBillingPreference,
  purchaseSubscriptionWithBalance,
  subscriptionErrorMessage,
  subscriptionPlansQuery,
  subscriptionSelfQuery,
  updateBillingPreference,
  type BillingPreference,
  type SubscriptionPlan,
  type SubscriptionSelf,
  type UserSubscriptionRecord,
} from '../subscription'
import {
  BALANCE_PAYMENT_ID,
  baselineSubscriptionIds,
  buildSubscriptionMethods,
  clearPendingSubscription,
  prepareSubscriptionPayment,
  rememberPendingSubscription,
  subscriptionPaymentErrorMessage,
  type SubscriptionPaymentMethod,
} from '../subscription-payment'
import { clearLastTopup, submitPaymentForm } from '../topup'

import { ErrorBlock, Section, Skeleton } from './DataState'
import { SubscriptionPlanCard } from './SubscriptionPlanCard'
import { SubscriptionOverview } from './SubscriptionOverview'
import { SubscriptionPurchaseDialog } from './SubscriptionPurchaseDialog'

const page = copy.pages.consoleWallet.subscription
const shared = copy.pages.consoleShared

function countPurchases(
  records: UserSubscriptionRecord[] | undefined,
): Map<number, number> {
  const counts = new Map<number, number>()
  for (const record of records ?? []) {
    const planId = record.subscription.plan_id
    counts.set(planId, (counts.get(planId) ?? 0) + 1)
  }
  return counts
}

function pickSubscriptions(data: SubscriptionSelf | undefined): UserSubscriptionRecord[] {
  if (!data) return []
  return data.all_subscriptions.length > 0
    ? data.all_subscriptions
    : data.subscriptions
}

/**
 * Wallet subscription block: current subscriptions with expiry and remaining
 * quota, billing preference, and the purchasable plans. Each plan can be paid
 * from the wallet balance or through any online gateway the operator enabled
 * and the plan is configured for; unconfigured gateways stay hidden.
 */
export function SubscriptionSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const plans = useQuery(subscriptionPlansQuery())
  const self = useQuery(subscriptionSelfQuery())
  const topupInfo = useQuery(topupInfoQuery())

  const [preference, setPreference] = useState<BillingPreference>('subscription_first')
  const [savingPreference, setSavingPreference] = useState(false)
  const [purchaseTarget, setPurchaseTarget] = useState<SubscriptionPlan | null>(null)
  const [selectedMethodId, setSelectedMethodId] = useState(BALANCE_PAYMENT_ID)
  const [purchaseError, setPurchaseError] = useState('')
  const [purchasing, setPurchasing] = useState(false)

  useEffect(() => {
    if (self.data) setPreference(self.data.billing_preference)
  }, [self.data])

  const planById = useMemo(() => {
    const map = new Map<number, SubscriptionPlan>()
    for (const record of plans.data ?? []) map.set(record.plan.id, record.plan)
    return map
  }, [plans.data])

  const purchaseCounts = useMemo(
    () => countPurchases(self.data?.all_subscriptions),
    [self.data],
  )

  const methodsByPlanId = useMemo(() => {
    const map = new Map<number, SubscriptionPaymentMethod[]>()
    for (const record of plans.data ?? []) {
      map.set(record.plan.id, buildSubscriptionMethods(record.plan, topupInfo.data))
    }
    return map
  }, [plans.data, topupInfo.data])

  const purchaseMethods = useMemo(
    () => (purchaseTarget ? buildSubscriptionMethods(purchaseTarget, topupInfo.data) : []),
    [purchaseTarget, topupInfo.data],
  )

  useEffect(() => {
    if (!purchaseTarget || purchaseMethods.length === 0) return
    if (!purchaseMethods.some((method) => method.id === selectedMethodId)) {
      setSelectedMethodId(purchaseMethods[0].id)
    }
  }, [purchaseTarget, purchaseMethods, selectedMethodId])

  const subscriptions = pickSubscriptions(self.data)
  const activeCount = self.data?.subscriptions.length ?? 0

  async function changePreference(next: string) {
    if (savingPreference) return
    const nextValue = normalizeBillingPreference(next)
    const previous = preference
    setPreference(nextValue)
    setSavingPreference(true)
    try {
      const saved = await updateBillingPreference(nextValue)
      setPreference(saved)
      toast.show({ title: page.preference.saved, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: ['console', 'subscription', 'self'] })
    } catch (error) {
      setPreference(previous)
      toast.show({
        title: subscriptionErrorMessage(error, page.preference.failed),
        tone: 'error',
      })
    } finally {
      setSavingPreference(false)
    }
  }

  function openPurchase(plan: SubscriptionPlan) {
    const available = buildSubscriptionMethods(plan, topupInfo.data)
    setPurchaseError('')
    setSelectedMethodId(available[0]?.id ?? BALANCE_PAYMENT_ID)
    setPurchaseTarget(plan)
  }

  function closePurchase() {
    if (purchasing) return
    setPurchaseTarget(null)
    setPurchaseError('')
  }

  async function confirmPurchase() {
    if (!purchaseTarget || purchasing) return
    const plan = purchaseTarget
    const method =
      purchaseMethods.find((item) => item.id === selectedMethodId) ?? purchaseMethods[0]
    if (!method) {
      setPurchaseError(page.errors.paymentMethodUnsupported)
      return
    }
    setPurchasing(true)
    setPurchaseError('')

    if (method.kind === 'balance') {
      try {
        await purchaseSubscriptionWithBalance(plan.id)
        clearPendingSubscription()
        toast.show({ title: page.buySuccess, tone: 'success' })
        setPurchaseTarget(null)
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['console', 'subscription', 'self'] }),
          queryClient.invalidateQueries({ queryKey: ['console', 'subscription', 'plans'] }),
          queryClient.invalidateQueries({ queryKey: ['console', 'wallet'] }),
          queryClient.invalidateQueries({ queryKey: ['console', 'wallet-transactions'] }),
        ])
      } catch (error) {
        setPurchaseError(subscriptionErrorMessage(error, page.buyFailed))
      } finally {
        setPurchasing(false)
      }
      return
    }

    clearLastTopup()
    try {
      const action = await prepareSubscriptionPayment(method, plan)
      rememberPendingSubscription({
        provider: action.provider,
        tradeNo: action.tradeNo,
        planId: plan.id,
        baselineIds: baselineSubscriptionIds(self.data),
      })
      toast.show({ title: page.redirecting, tone: 'success' })
      if (action.kind === 'form') {
        submitPaymentForm(action.url, action.params)
        return
      }
      assignWindowLocation(action.url)
    } catch (error) {
      setPurchasing(false)
      setPurchaseError(subscriptionPaymentErrorMessage(error, page.errors.gatewayFailed))
    }
  }

  let selfContent: ReactNode
  if (self.isPending) {
    selfContent = (
      <div role="status" aria-label={shared.loading} className="space-y-3">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-20 w-full" />
      </div>
    )
  } else if (self.isError) {
    selfContent = <ErrorBlock error={self.error} onRetry={() => void self.refetch()} />
  } else {
    selfContent = (
      <SubscriptionOverview
        subscriptions={subscriptions}
        activeCount={activeCount}
        planById={planById}
        preference={preference}
        savingPreference={savingPreference}
        onPreferenceChange={(next) => void changePreference(next)}
      />
    )
  }

  let plansContent: ReactNode
  if (plans.isPending) {
    plansContent = (
      <div
        role="status"
        aria-label={shared.loading}
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3"
      >
        {[0, 1, 2].map((item) => (
          <Skeleton key={item} className="h-44 w-full" />
        ))}
      </div>
    )
  } else if (plans.isError) {
    plansContent = <ErrorBlock error={plans.error} onRetry={() => void plans.refetch()} />
  } else if (plans.data.length === 0) {
    plansContent = <Empty title={page.noPlansTitle} reason={page.noPlansReason} />
  } else {
    plansContent = (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {plans.data.map((record) => (
          <SubscriptionPlanCard
            key={record.plan.id}
            plan={record.plan}
            purchaseCount={purchaseCounts.get(record.plan.id) ?? 0}
            paymentMethods={methodsByPlanId.get(record.plan.id) ?? []}
            onBuy={openPurchase}
          />
        ))}
      </div>
    )
  }

  return (
    <>
      <Section className="mt-9" title={page.title} hint={page.hint}>
        {selfContent}

        <div className="mt-6 border-t border-line pt-5">
          <h3 className="mb-3 text-body font-semibold text-ink">{page.plansTitle}</h3>
          {plansContent}
        </div>
      </Section>

      <SubscriptionPurchaseDialog
        plan={purchaseTarget}
        methods={purchaseMethods}
        selectedMethodId={selectedMethodId}
        onSelectMethod={(methodId) => {
          setSelectedMethodId(methodId)
          setPurchaseError('')
        }}
        error={purchaseError}
        purchasing={purchasing}
        onClose={closePurchase}
        onConfirm={() => void confirmPurchase()}
      />
    </>
  )
}
