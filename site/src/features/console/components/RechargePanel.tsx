import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { assignWindowLocation } from '@/lib/navigation'
import { Button, Input, Tag, buttonClasses, useToast } from '@/ui'

import {
  quoteTopupAmount,
  requestAlipayTopup,
  requestCreemTopup,
  requestEpayTopup,
  requestStripeTopup,
  requestWaffoPancakeTopup,
  requestWaffoTopup,
  topupInfoQuery,
} from '../api'
import {
  buildTopupMethods,
  clearLastTopup,
  CREEM_METHOD_TYPE,
  formatCreemPrice,
  maxTopupForMethod,
  minTopupForMethod,
  parseCreemProducts,
  parseWaffoPayMethods,
  paymentErrorMessage,
  redirectErrorMessage,
  rememberLastTopup,
} from '../topup'
import type { CreemProduct } from '../types'

import { ErrorBlock, Skeleton } from './DataState'

const recharge = copy.pages.consoleWallet.recharge

/**
 * Selectable pill used by the existing amount presets and payment choices.
 * Rounded full for the gateway pills; product cards use their own layout.
 */
function pickButtonClass(active: boolean): string {
  return active
    ? 'rounded-full border border-brand bg-brand-soft px-3.5 py-1.5 text-meta font-medium text-brand-ink'
    : 'rounded-lg border border-line bg-surface/70 px-3.5 py-1.5 text-meta text-ink-2 transition-colors hover:border-line-strong hover:text-ink'
}

/**
 * Wallet recharge card.
 *
 * Every gateway advertised by GET /user/topup/info renders as a payment
 * option: alipay_direct and epay keep their existing flows, while Stripe,
 * Creem, Waffo and Waffo Pancake use their own amount/pay endpoints. The
 * actual payable is always the backend quote for the selected gateway.
 */
export function RechargePanel() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const info = useQuery(topupInfoQuery())
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('')
  const [creemProductId, setCreemProductId] = useState('')
  const [waffoIndex, setWaffoIndex] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const data = info.data
  const methods = buildTopupMethods(data)
  const creemProducts = parseCreemProducts(data?.creem_products)
  const waffoMethods = parseWaffoPayMethods(data?.waffo_pay_methods)
  const amountOptions = Array.isArray(data?.amount_options) ? data.amount_options : []
  const onlineTopupEnabled = methods.length > 0
  const isCreem = method === CREEM_METHOD_TYPE

  const selectedMethod = methods.find((item) => item.type === method)
  const amountNumber = Number(amount)
  const amountValid = Number.isInteger(amountNumber) && amountNumber > 0
  const minAmount = minTopupForMethod(data, selectedMethod)
  const maxAmount = maxTopupForMethod(method)
  const amountWithinRange =
    amountValid &&
    amountNumber >= minAmount &&
    (maxAmount === null || amountNumber <= maxAmount)

  const selectedCreemProduct: CreemProduct | undefined =
    creemProducts.find((product) => product.productId === creemProductId) ??
    creemProducts[0]

  // Group ratios and discounts are server-owned; never compute a payable here.
  const quote = useQuery({
    queryKey: ['console', 'topup-quote', amountNumber, method],
    queryFn: () => quoteTopupAmount(amountNumber, method),
    enabled:
      onlineTopupEnabled && !isCreem && method !== '' && amountWithinRange,
    retry: false,
    staleTime: 0,
  })
  const payable =
    !isCreem && quote.data && quote.data > 0 ? quote.data : null

  useEffect(() => {
    const infoData = info.data
    if (!infoData) return
    const available = buildTopupMethods(infoData)
    setMethod((current) => {
      if (current && available.some((item) => item.type === current)) return current
      const preferred = available.find((item) => item.type === 'alipay_direct')
      return preferred?.type ?? available[0]?.type ?? ''
    })
    setAmount((current) => {
      if (current) return current
      const first = Array.isArray(infoData.amount_options)
        ? infoData.amount_options[0]
        : undefined
      return first ? String(first) : ''
    })
  }, [info.data])

  function selectMethod(nextType: string) {
    setMethod(nextType)
    setError(null)
    if (nextType === 'waffo') setWaffoIndex(null)
  }

  async function submit() {
    setError(null)
    if (!data || !method) return

    if (isCreem) {
      if (!selectedCreemProduct) {
        setError(recharge.errors.productRequired)
        return
      }
      setSubmitting(true)
      clearLastTopup()
      try {
        const payment = await requestCreemTopup(selectedCreemProduct.productId)
        const invalid = redirectErrorMessage(payment?.checkout_url)
        if (invalid || !payment) {
          setError(invalid ?? recharge.errors.failed)
          setSubmitting(false)
          return
        }
        rememberLastTopup(payment.order_id, 'creem')
        toast.show({ title: recharge.redirecting, tone: 'success' })
        assignWindowLocation(payment.checkout_url)
      } catch (payError) {
        setError(paymentErrorMessage(payError, recharge.errors.failed))
        setSubmitting(false)
      }
      return
    }

    if (!amount.trim()) {
      setError(recharge.errors.amountRequired)
      return
    }
    if (!amountValid) {
      setError(recharge.errors.amountInvalid)
      return
    }
    if (amountNumber < minAmount) {
      setError(recharge.errors.tooLow(String(minAmount)))
      return
    }
    if (maxAmount !== null && amountNumber > maxAmount) {
      setError(recharge.errors.tooHigh(String(maxAmount)))
      return
    }
    if (payable === null) {
      setError(recharge.quoteFailed)
      return
    }

    setSubmitting(true)
    clearLastTopup()
    try {
      if (method === 'alipay_direct') {
        const client =
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(max-width: 768px)').matches
            ? 'wap'
            : 'pc'
        const payment = await requestAlipayTopup(amountNumber, client)
        const invalid = redirectErrorMessage(payment?.data?.pay_url)
        if (invalid || !payment?.data?.trade_no) {
          setError(invalid ?? recharge.errors.failed)
          setSubmitting(false)
          return
        }
        rememberLastTopup(payment.data.trade_no, 'alipay')
        toast.show({ title: recharge.redirecting, tone: 'success' })
        assignWindowLocation(payment.data.pay_url)
        return
      }

      if (method === 'stripe') {
        const payment = await requestStripeTopup(amountNumber)
        const invalid = redirectErrorMessage(payment?.pay_link)
        if (invalid || !payment) {
          setError(invalid ?? recharge.errors.failed)
          setSubmitting(false)
          return
        }
        // Stripe never returns our reference id to the browser, so only the
        // callback confirmation applies after the return redirect.
        toast.show({ title: recharge.redirecting, tone: 'success' })
        assignWindowLocation(payment.pay_link)
        return
      }

      if (method === 'waffo') {
        const payment = await requestWaffoTopup(amountNumber, waffoIndex)
        const invalid = redirectErrorMessage(payment?.payment_url)
        if (invalid || !payment) {
          setError(invalid ?? recharge.errors.failed)
          setSubmitting(false)
          return
        }
        rememberLastTopup(payment.order_id, 'waffo')
        toast.show({ title: recharge.redirecting, tone: 'success' })
        assignWindowLocation(payment.payment_url)
        return
      }

      if (method === 'waffo_pancake') {
        const payment = await requestWaffoPancakeTopup(amountNumber)
        const invalid = redirectErrorMessage(payment?.checkout_url)
        if (invalid || !payment) {
          setError(invalid ?? recharge.errors.failed)
          setSubmitting(false)
          return
        }
        rememberLastTopup(payment.order_id, 'waffo_pancake')
        toast.show({ title: recharge.redirecting, tone: 'success' })
        assignWindowLocation(payment.checkout_url)
        return
      }

      const payment = await requestEpayTopup(amountNumber, method)
      if (!payment?.url || !payment.data) {
        setError(recharge.errors.failed)
        setSubmitting(false)
        return
      }
      if (payment.trade_no) {
        // The gateway redirect carries no order number; remember it so the
        // wallet can poll for the asynchronous callback after returning.
        rememberLastTopup(payment.trade_no)
      }
      toast.show({ title: recharge.redirecting, tone: 'success' })
      submitPaymentForm(payment.url, payment.data)
      await queryClient.invalidateQueries({ queryKey: ['console', 'topup-info'] })
    } catch (payError) {
      setError(paymentErrorMessage(payError, recharge.errors.failed))
      setSubmitting(false)
    }
  }

  const discount =
    !isCreem && Number.isInteger(amountNumber)
      ? data?.discount?.[String(amountNumber)]
      : undefined

  let payableCopy: string
  if (!amountValid || amountNumber < minAmount) {
    payableCopy = recharge.actualPayHint
  } else if (maxAmount !== null && amountNumber > maxAmount) {
    payableCopy = recharge.errors.tooHigh(String(maxAmount))
  } else if (payable !== null) {
    payableCopy = recharge.actualPay(payable.toFixed(2))
  } else if (quote.isError) {
    payableCopy = paymentErrorMessage(quote.error, recharge.quoteFailed, minAmount)
  } else {
    payableCopy = '…'
  }

  let canSubmit: boolean
  if (isCreem) {
    canSubmit = Boolean(selectedCreemProduct)
  } else {
    canSubmit = amountWithinRange && payable !== null
  }

  let content: ReactNode
  if (info.isPending) {
    content = (
      <div className="mt-4 space-y-3">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-32" />
      </div>
    )
  } else if (info.isError) {
    content = (
      <ErrorBlock className="mt-4" error={info.error} onRetry={() => void info.refetch()} />
    )
  } else if (!onlineTopupEnabled || methods.length === 0) {
    content = (
      <>
        <p className="mt-2 text-meta leading-6 text-ink-3">{recharge.unavailableBody}</p>
        {data?.topup_link ? (
          <a
            href={data.topup_link}
            target="_blank"
            rel="noreferrer"
            className={buttonClasses('secondary', 'md', 'mt-4')}
          >
            {recharge.topupLink}
          </a>
        ) : null}
      </>
    )
  } else {
    content = (
      <>
        <p className="mt-2 text-meta leading-6 text-ink-3">
          {isCreem ? recharge.creem.hint : recharge.body}
        </p>

        {isCreem ? (
          <CreemProductPicker
            products={creemProducts}
            selectedId={selectedCreemProduct?.productId ?? ''}
            onSelect={(product) => {
              setCreemProductId(product.productId)
              setError(null)
            }}
          />
        ) : (
          <div className="mt-4">
            <label
              htmlFor="recharge-amount"
              className="mb-2 block text-body font-medium text-ink"
            >
              {recharge.amount}
            </label>
            {amountOptions.length > 0 ? (
              <div className="mb-2 flex flex-wrap gap-2">
                {amountOptions.map((option) => {
                  const active = amount === String(option)
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setAmount(String(option))}
                      className={
                        active
                          ? 'rounded-lg border border-brand bg-brand-soft px-3.5 py-1.5 text-meta font-medium text-brand-ink'
                          : 'rounded-lg border border-line bg-surface/70 px-3.5 py-1.5 text-meta text-ink-2 transition-colors hover:border-line-strong hover:text-ink'
                      }
                    >
                      {option} 元
                    </button>
                  )
                })}
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <Input
                id="recharge-amount"
                inputMode="numeric"
                placeholder={recharge.amountPlaceholder}
                value={amount}
                invalid={Boolean(error)}
                onChange={(event) => setAmount(event.target.value)}
              />
              <span className="shrink-0 text-meta text-ink-3">元</span>
            </div>
            <p className="mt-1.5 text-meta leading-5 text-ink-3">
              {recharge.min(String(minAmount))}
              {discount ? ` · ${recharge.discount(formatDiscount(discount))}` : ''}
            </p>
            <div
              data-testid="topup-payable"
              className="mt-3 glass-inset px-3.5 py-2.5"
            >
              <div className="text-body font-semibold tabular-nums text-ink">
                {payableCopy}
              </div>
              {amountWithinRange && payable !== null ? (
                <div className="mt-1 text-caption leading-5 text-ink-3">
                  {recharge.actualPayHint}
                </div>
              ) : null}
            </div>
          </div>
        )}

        {methods.length > 1 ? (
          <div className="mt-4">
            <div className="mb-2 text-body font-medium text-ink">{recharge.method}</div>
            <div className="flex flex-wrap gap-2">
              {methods.map((item) => (
                <button
                  key={item.type}
                  type="button"
                  aria-pressed={method === item.type}
                  onClick={() => selectMethod(item.type)}
                  className={pickButtonClass(method === item.type)}
                >
                  {item.name}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {method === 'waffo' && waffoMethods.length > 0 ? (
          <div className="mt-4">
            <div className="mb-2 text-body font-medium text-ink">
              {recharge.waffo.title}
            </div>
            <div
              role="group"
              aria-label={recharge.waffo.title}
              className="flex flex-wrap gap-2"
            >
              <button
                type="button"
                aria-pressed={waffoIndex === null}
                onClick={() => setWaffoIndex(null)}
                className={pickButtonClass(waffoIndex === null)}
              >
                {recharge.waffo.auto}
              </button>
              {waffoMethods.map((item, index) => {
                const label = item.name || item.payMethodType || `#${index + 1}`
                return (
                  <button
                    key={`${item.payMethodType}-${index}`}
                    type="button"
                    aria-pressed={waffoIndex === index}
                    onClick={() => setWaffoIndex(index)}
                    className={pickButtonClass(waffoIndex === index)}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            <p className="mt-1.5 text-meta leading-5 text-ink-3">
              {recharge.waffo.hint}
            </p>
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="mt-3 text-meta leading-5 text-danger">
            {error}
          </p>
        ) : null}

        <Button
          className="mt-4"
          loading={submitting}
          disabled={!canSubmit}
          onClick={() => void submit()}
        >
          {submitting ? recharge.paying : recharge.action}
        </Button>
        <ul className="mt-4 space-y-1.5">
          {discount !== undefined ? (
            <li className="flex gap-2 text-meta leading-5 text-ink-2">
              <span aria-hidden="true" className="text-brand">
                ·
              </span>
              <span>{recharge.exchange(formatExchange(discount))}</span>
            </li>
          ) : null}
          {recharge.billingRules.map((rule) => (
            <li key={rule} className="flex gap-2 text-meta leading-5 text-ink-2">
              <span aria-hidden="true" className="text-brand">
                ·
              </span>
              <span>{rule}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-meta leading-5 text-ink-3">{recharge.hint}</p>
      </>
    )
  }

  return (
    <section className="glass p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-title font-semibold tracking-tight text-ink">
          {recharge.title}
        </h2>
        {onlineTopupEnabled && methods.length > 0 ? (
          <Tag tone="brand">{selectedMethod?.name ?? methods[0]?.name}</Tag>
        ) : (
          <Tag tone="neutral">{recharge.unconfiguredTag}</Tag>
        )}
      </div>
      {content}
    </section>
  )
}

interface CreemProductPickerProps {
  products: CreemProduct[]
  selectedId: string
  onSelect: (product: CreemProduct) => void
}

/** Product cards for Creem: choosing one fixes the amount and credited quota. */
function CreemProductPicker(props: CreemProductPickerProps) {
  if (props.products.length === 0) {
    return (
      <p className="mt-4 text-meta leading-6 text-ink-3">{recharge.creem.empty}</p>
    )
  }
  return (
    <div className="mt-4">
      <div className="mb-2 text-body font-medium text-ink">{recharge.creem.title}</div>
      <div role="group" aria-label={recharge.creem.title} className="grid gap-2 sm:grid-cols-2">
        {props.products.map((product) => {
          const active = props.selectedId === product.productId
          return (
            <button
              key={product.productId}
              type="button"
              aria-pressed={active}
              onClick={() => props.onSelect(product)}
              className={
                active
                  ? 'rounded-lg border border-brand bg-brand-soft px-3.5 py-3 text-left'
                  : 'rounded-lg border border-line bg-surface/70 px-3.5 py-3 text-left transition-colors hover:border-line-strong'
              }
            >
              <span className="block text-body font-semibold text-ink">
                {product.name}
              </span>
              <span className="mt-1 block text-meta tabular-nums text-brand-ink">
                {formatCreemPrice(product.price, product.currency)}
              </span>
              <span className="mt-0.5 block text-meta text-ink-3">
                {recharge.creem.quota(formatYuan(product.quota))}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function formatDiscount(discount: number): string {
  if (!Number.isFinite(discount) || discount <= 0) return '—'
  return (discount * 10).toFixed(1).replace(/\.0$/, '')
}

/**
 * The credited balance per 1 元 paid, from the backend's top-up ratio. This is
 * the raw ratio, unlike formatDiscount, which expresses the same number as a
 * 折 figure (a ratio of 1 is "10").
 */
function formatExchange(discount: number): string {
  return discount.toFixed(2).replace(/\.?0+$/, '')
}

/** Navigate the whole tab to the gateway with its hidden form fields. */
function submitPaymentForm(url: string, params: Record<string, string>) {
  const form = document.createElement('form')
  form.action = url
  form.method = 'POST'
  form.style.display = 'none'
  for (const [key, value] of Object.entries(params)) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = key
    input.value = String(value)
    form.appendChild(input)
  }
  document.body.appendChild(form)
  form.submit()
  form.remove()
}
