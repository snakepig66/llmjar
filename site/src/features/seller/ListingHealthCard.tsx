/**
 * 渠道健康卡（P5）: one card per listing on 我的渠道.
 *
 * Everything here comes from two existing seller APIs:
 *   - sellerListingsQuery: vendor/models/status/key fingerprint and actions;
 *   - sellerListingsHealthQuery: latest probe + today's requests/rate/income.
 *
 * The dot is a three-state reading of today's success rate. A listing with no
 * requests has no sample and stays grey, so a brand-new channelis never shown
 * as "offline".
 */

import type { ReactNode } from 'react'

import { copy } from '@/copy'
import { withLogoVersion } from '@/features/market/model-logo'
import { cn } from '@/lib/cn'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import { ModelName, Multiplier, Tag } from '@/ui'

import type { SellerListing, SellerListingHealth } from './api'
import { vendorLogoUrl, vendorName } from './api'
import { probeFailReasonLabel } from './errors'
import { healthProbeLatencyMs, probeTypeLabel } from './probe'
import {
  listingHealthLevel,
  listingStatusView,
  pauseReasonView,
  successRateText,
  type ListingHealthLevel,
} from './status'

const page = copy.pages.sellerListings
const healthCopy = page.health
const common = copy.pages.sellerCommon

const dotClass: Record<ListingHealthLevel, string> = {
  healthy: 'bg-[var(--color-ok)] shadow-[0_0_0_3px_rgb(22_163_74/0.14)]',
  degraded: 'bg-warn shadow-[0_0_0_3px_rgb(245_158_11/0.16)]',
  offline: 'bg-danger shadow-[0_0_0_3px_rgb(229_72_77/0.14)]',
  unknown: 'bg-ink-3/70',
}

const labelClass: Record<ListingHealthLevel, string> = {
  healthy: 'text-[var(--color-ok)]',
  degraded: 'text-warn',
  offline: 'text-danger',
  unknown: 'text-ink-3',
}

/** Colour + label of the three-state health dot; exported for tests. */
export function healthLevelView(level: ListingHealthLevel): { label: string; dot: string } {
  switch (level) {
    case 'healthy':
      return { label: healthCopy.available, dot: dotClass.healthy }
    case 'degraded':
      return { label: healthCopy.degraded, dot: dotClass.degraded }
    case 'offline':
      return { label: healthCopy.offline, dot: dotClass.offline }
    default:
      return { label: healthCopy.noSample, dot: dotClass.unknown }
  }
}

function Metric({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-ink-3">{label}</dt>
      <dd className="mt-1 tabular-nums text-body font-semibold text-ink">{value}</dd>
      {hint ? <dd className="mt-0.5 text-caption leading-4 text-ink-3">{hint}</dd> : null}
    </div>
  )
}

function isZeroMicro(value: number | string): boolean {
  return String(value) === '0'
}

function MultiplierReadout({ listing }: { listing: SellerListing }) {
  const min = listing.multiplier_min_milli ?? listing.multiplier_milli
  const max = listing.multiplier_max_milli ?? listing.multiplier_milli
  if (min === max) return <Multiplier milli={min} />
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <Multiplier milli={min} showSaving={false} />
      <span className="text-ink-3">–</span>
      <Multiplier milli={max} showSaving={false} />
    </span>
  )
}

function VendorAvatar({ name, logo }: { name: string; logo: string }) {
  if (logo) {
    return (
      <span
        aria-hidden="true"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-line/60 bg-surface/90"
      >
        <img
          src={withLogoVersion(logo)}
          alt=""
          width={24}
          height={24}
          className="h-6 w-6 rounded-sm object-contain"
        />
      </span>
    )
  }
  return (
    <span
      aria-hidden="true"
      className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-brand/20 bg-brand-soft text-body font-semibold text-brand-ink"
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  )
}

export interface ListingHealthCardProps {
  listing: SellerListing
  health?: SellerListingHealth | null
  actions?: ReactNode
}

export function ListingHealthCard({ listing, health, actions }: ListingHealthCardProps) {
  const level = listingHealthLevel(health)
  const levelView = healthLevelView(level)
  const status = listingStatusView(listing.status)
  const probe = health?.latest_probe ?? null
  const probeLabel = probe ? probeTypeLabel(probe.type) : ''
  const latency = healthProbeLatencyMs(probe)
  const rate = successRateText(health)
  const requests = health?.today_requests ?? 0
  const income = health?.today_income_micro ?? 0
  const vendorDisplay = vendorName(listing.vendor)
  const title = listing.label?.trim() || vendorDisplay
  const showVendorSubtitle = Boolean(listing.label?.trim() && listing.label.trim() !== vendorDisplay)
  const logo = vendorLogoUrl(listing.vendor)
  const rpm = listing.rpm_limit > 0 ? String(listing.rpm_limit) : common.unlimited
  const cap = isZeroMicro(listing.daily_cap_micro)
    ? common.unlimited
    : formatYuan(listing.daily_cap_micro)
  const probeFailReason = probe && !probe.ok && probe.fail_reason ? probe.fail_reason : ''
  const isPaused = listing.status === 'paused'

  return (
    <article
      aria-label={`${healthCopy.ariaLabel} ${vendorDisplay} #${listing.id}`}
      className="listing-card flex h-full flex-col rounded-xl border border-line bg-surface p-5 shadow-xs transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-sm"
    >
      <header className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <VendorAvatar name={vendorDisplay} logo={logo} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-title font-semibold leading-snug text-ink">{title}</h3>
              <span className="shrink-0 tabular-nums text-caption text-ink-3">#{listing.id}</span>
              <Tag tone={status.tone} dot>
                {status.label}
              </Tag>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-3">
              <span className="inline-flex items-center gap-1.5">
                <span
                  role="img"
                  aria-label={levelView.label}
                  className={cn('h-2 w-2 shrink-0 rounded-full', levelView.dot)}
                />
                <span className={cn('font-medium', labelClass[level])}>{levelView.label}</span>
              </span>
              {showVendorSubtitle ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{vendorDisplay}</span>
                </>
              ) : null}
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {page.keyPrefix} {listing.key_fingerprint8 || '—'}
              </span>
            </div>
          </div>
        </div>

        <div className="shrink-0 text-right">
          <div className="text-caption text-ink-3">{healthCopy.todayIncome}</div>
          <div className="mt-0.5 tabular-nums text-h3 font-semibold leading-tight text-ink">
            {formatYuan(income)}
          </div>
        </div>
      </header>

      <div className="mt-4 flex flex-1 flex-col gap-3">
        {listing.models.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {listing.models.map((model) => (
              <span
                key={model}
                className="inline-flex max-w-full items-center rounded-md border border-line/60 bg-bg-subtle/70 px-2 py-0.5 text-caption font-medium text-ink-2"
              >
                <ModelName model={model} vendor={listing.vendor} size="sm" />
              </span>
            ))}
          </div>
        ) : null}

        <div className="rounded-md border border-line/60 bg-bg/70 p-3.5">
          <dl className="listing-card-metrics">
            <Metric
              label={healthCopy.successRate}
              value={rate}
              hint={requests > 0 ? healthCopy.requests(requests) : healthCopy.noSamples}
            />
            <Metric
              label={healthCopy.latency}
              value={latency !== null ? `${latency} ms` : '—'}
            />
            <Metric
              label={page.columns.multiplier}
              value={<MultiplierReadout listing={listing} />}
            />
            <div className="listing-card-probe min-w-0">
              <dt className="text-caption text-ink-3">
                {healthCopy.lastProbe}
                {probeLabel ? ` · ${probeLabel}` : ''}
              </dt>
              {probe ? (
                <dd className="mt-1 flex flex-wrap items-center gap-2">
                  <Tag tone={probe.ok ? 'brand' : 'danger'} dot>
                    {probe.ok ? healthCopy.probePassed : healthCopy.probeFailed}
                  </Tag>
                  <span className="tabular-nums text-caption text-ink-3">
                    {healthCopy.checkedAt(formatDateTime(probe.created_at))}
                  </span>
                </dd>
              ) : (
                <dd className="mt-1 text-caption text-ink-3">{healthCopy.noProbe}</dd>
              )}
            </div>
          </dl>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line/50 pt-2.5 text-caption text-ink-3">
            <span>
              并发 <strong className="font-medium text-ink-2 tabular-nums">{listing.concurrency_limit}</strong>
            </span>
            <span>
              RPM <strong className="font-medium text-ink-2 tabular-nums">{rpm}</strong>
            </span>
            <span>
              {page.dailyPrefix}{' '}
              <strong className="font-medium text-ink-2 tabular-nums">{cap}</strong>
            </span>
          </div>
        </div>

        {probeFailReason || isPaused ? (
          <div className="mt-auto space-y-1.5">
            {probeFailReason ? (
              <p className="rounded-md border border-rose-200/70 bg-rose-50/75 px-3 py-1.5 text-caption leading-5 text-danger">
                {healthCopy.failReason}：{probeFailReasonLabel(probeFailReason)}
              </p>
            ) : null}
            {isPaused ? (
              <p className="rounded-md border border-amber-200/70 bg-amber-50/75 px-3 py-1.5 text-caption leading-5 text-amber-800">
                {pauseReasonView(listing.pause_reason || 'manual')}
                {listing.resume_at ? ` · ${page.resumeAt(formatDateTime(listing.resume_at))}` : ''}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {actions ? (
        <footer className="mt-4 flex flex-wrap items-center gap-2 border-t border-line/60 pt-3">
          {actions}
        </footer>
      ) : null}
    </article>
  )
}
