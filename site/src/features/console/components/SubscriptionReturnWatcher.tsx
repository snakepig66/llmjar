import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Button } from '@/ui'

import { fetchTopUpRecord } from '../api'
import { fetchSubscriptionSelf } from '../subscription'
import {
  clearPendingSubscription,
  readPendingSubscription,
  subscriptionActivated,
} from '../subscription-payment'

import { Notice } from './form'
import {
  TOPUP_CONFIRM_POLL_INTERVAL_MS,
  TOPUP_CONFIRM_POLL_MAX_ATTEMPTS,
} from './TopupReturnWatcher'

const page = copy.pages.consoleWallet.subscription

type SubscriptionReturnState = 'idle' | 'confirming' | 'success' | 'timeout'

export interface SubscriptionReturnWatcherProps {
  /** The wallet route's `topup` search value; only `returning` starts polling. */
  topup?: string
}

/**
 * Post-redirect confirmation for an externally paid subscription.
 *
 * Gateways that return a subscription order number (epay, Creem, Waffo
 * Pancake) poll the top-up row the backend writes when the order completes;
 * Stripe returns no order number, so the watcher polls /subscription/self for a
 * new active record for the purchased plan. On success the subscription block
 * and wallet refresh, matching the top-up return flow.
 */
export function SubscriptionReturnWatcher(props: SubscriptionReturnWatcherProps) {
  const queryClient = useQueryClient()
  const [state, setState] = useState<SubscriptionReturnState>('idle')
  const [reference, setReference] = useState('')

  useEffect(() => {
    if (props.topup !== 'returning') return
    const pending = readPendingSubscription()
    if (!pending) return

    setReference(pending.trade_no ?? '')
    setState('confirming')
    let cancelled = false
    let timer = 0
    let attempts = 0

    const confirmed = async (): Promise<boolean> => {
      if (pending.trade_no) {
        const record = await fetchTopUpRecord(pending.trade_no)
        return record?.status === 'success'
      }
      return subscriptionActivated(await fetchSubscriptionSelf(), pending)
    }

    const tick = async () => {
      attempts += 1
      try {
        if (await confirmed()) {
          if (cancelled) return
          setState('success')
          clearPendingSubscription()
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['console', 'subscription'] }),
            queryClient.invalidateQueries({ queryKey: ['console', 'wallet'] }),
            queryClient.invalidateQueries({ queryKey: ['console', 'wallet-transactions'] }),
          ])
          return
        }
      } catch {
        // Keep polling: a transient failure is not a payment verdict.
      }
      if (cancelled) return
      if (attempts >= TOPUP_CONFIRM_POLL_MAX_ATTEMPTS) {
        setState('timeout')
        return
      }
      timer = window.setTimeout(
        () => void tick(),
        TOPUP_CONFIRM_POLL_INTERVAL_MS,
      )
    }
    void tick()

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [props.topup, queryClient])

  if (state === 'idle') return null
  if (state === 'confirming') {
    return (
      <Notice tone="brand" title={page.return.confirmingTitle} className="mt-5">
        {page.return.confirming}
      </Notice>
    )
  }
  if (state === 'success') {
    return (
      <Notice tone="brand" className="mt-5">
        {page.return.success}
      </Notice>
    )
  }
  return (
    <Notice tone="warning" title={page.return.timeoutTitle} className="mt-5">
      <p>
        {reference ? page.return.timeout : page.return.timeoutNoRef}
        {reference ? (
          <span className="ml-1 font-medium tabular-nums">{reference}</span>
        ) : null}
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-2"
        onClick={() => setState('idle')}
      >
        {page.return.dismiss}
      </Button>
    </Notice>
  )
}
