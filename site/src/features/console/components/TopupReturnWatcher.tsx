import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Button } from '@/ui'

import { fetchAlipayTradeStatus, fetchTopUpRecord } from '../api'
import { clearLastTopup, readLastTopup } from '../topup'

import { Notice } from './form'

const page = copy.pages.consoleWallet

/** Post-redirect confirmation poll: every 3s, at most 40 tries (~2 minutes). */
export const TOPUP_CONFIRM_POLL_INTERVAL_MS = 3_000
export const TOPUP_CONFIRM_POLL_MAX_ATTEMPTS = 40

type TopupReturnState = 'idle' | 'confirming' | 'success' | 'timeout'

export interface TopupReturnWatcherProps {
  /** The wallet route's `topup` search value; only `returning` starts polling. */
  topup?: string
}

/**
 * After the gateway redirects back, the payment callback may not have arrived
 * yet. Poll the order for 30 seconds instead of telling the buyer the money
 * vanished; on timeout hand them the order number for support.
 *
 * Gateways that return a trade number (alipay, epay, creem, waffo, waffo
 * pancake) poll their order here. Stripe returns no trade number, so after its
 * redirect the async callback settles the order and the wallet refreshes.
 */
export function TopupReturnWatcher(props: TopupReturnWatcherProps) {
  const queryClient = useQueryClient()
  const [state, setState] = useState<TopupReturnState>('idle')
  const [orderNo, setOrderNo] = useState('')

  useEffect(() => {
    if (props.topup !== 'returning') return
    const remembered = readLastTopup()
    if (!remembered) return
    const tradeNo = remembered.trade_no
    const provider = remembered.provider ?? 'epay'

    setOrderNo(tradeNo)
    setState('confirming')
    let cancelled = false
    let timer = 0
    let attempts = 0

    const tick = async () => {
      attempts += 1
      try {
        const status =
          provider === 'alipay'
            ? await fetchAlipayTradeStatus(tradeNo)
            : (await fetchTopUpRecord(tradeNo))?.status
        if (cancelled) return
        if (status === 'success') {
          setState('success')
          clearLastTopup()
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['console', 'wallet'] }),
            queryClient.invalidateQueries({ queryKey: ['console', 'wallet-transactions'] }),
          ])
          return
        }
        if (provider === 'alipay' && status === 'closed') {
          setState('timeout')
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
      <Notice tone="brand" title={page.topupReturn.confirmingTitle} className="mt-5">
        {page.topupReturn.confirming}
      </Notice>
    )
  }
  if (state === 'success') {
    return (
      <Notice tone="brand" className="mt-5">
        {page.topupReturn.success}
      </Notice>
    )
  }
  return (
    <Notice tone="warning" title={page.topupReturn.timeoutTitle} className="mt-5">
      <p>
        {page.topupReturn.timeout}
        <span className="ml-1 font-medium tabular-nums">{orderNo}</span>
      </p>
      <Button
        variant="secondary"
        size="sm"
        className="mt-2"
        onClick={() => setState('idle')}
      >
        {page.topupReturn.dismiss}
      </Button>
    </Notice>
  )
}
