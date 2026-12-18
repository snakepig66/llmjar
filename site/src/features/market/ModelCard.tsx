import { Link } from '@tanstack/react-router'

import { copy } from '@/copy'
import { RatingBadge } from '@/features/reviews/components/Rating'
import { cn } from '@/lib/cn'
import { formatYuan } from '@/lib/money'

import { isOnSale, type SquareModel } from './api'
import { AddToKeyMenu } from './AddToKeyMenu'
import {
  CapabilityBadges,
  CopyModelButton,
  LatencyThroughput,
  ModelLogoMark,
  PriceRows,
  SlaBar,
  type PriceRowsPrice,
} from './ModelCardParts'
import { modelLogo } from './model-logo'
import { vendorLabel, vendorLogo, type VendorLookup } from './vendors'

export { formatCompactYuan } from './ModelCardParts'

export interface ModelCardSelect {
  selected: boolean
  /** The comparison is full; the card cannot be added until one is removed. */
  disabled?: boolean
  onToggle: () => void
}

export interface ModelCardProps {
  /** A market-square row: supply counts and the buyer price. */
  model: SquareModel
  vendorMeta?: VendorLookup
  showAddToKey?: boolean
  /** Present only while the page is in compare mode. */
  select?: ModelCardSelect
  className?: string
}

/** Share of the input price saved against the official base price, or null. */
function discountPercent(prices: PriceRowsPrice, basePrices?: PriceRowsPrice): number | null {
  const base = Number(basePrices?.input_micro_per_mtok ?? 0)
  const price = Number(prices.input_micro_per_mtok)
  if (!(base > 0) || !(price > 0) || price >= base) return null
  return Math.round((1 - price / base) * 100)
}

const compare = copy.pages.models.compare

export function ModelCard({
  model,
  vendorMeta,
  showAddToKey = false,
  select,
  className,
}: ModelCardProps) {
  const origin = model.origin_vendor || model.vendor
  const logo = modelLogo(model.model) || vendorLogo(origin, vendorMeta)

  // The square reports supply; pricing is a single flat buyer price.
  const prices = model.prices.flat
  const perCallMicro = model.per_call_price_micro ?? 0
  const basePrices = undefined
  const onSale = isOnSale(model)
  const channelCount = model.channel_count
  const discount = prices ? discountPercent(prices, basePrices) : null

  return (
    <div
      className={cn(
        'group relative flex flex-col justify-between rounded-2xl border border-line bg-surface p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-[transform,box-shadow,border-color] duration-200',
        'hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-[0_14px_34px_-14px_rgba(59,91,255,0.18)]',
        select?.selected && 'border-brand ring-2 ring-brand/25',
        className,
      )}
    >
      <div>
        {/* Header: Logo, Model Name, Copy Icon */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <ModelLogoMark model={model.model} logo={logo} />
            <Link
              to="/models/$id"
              params={{ id: model.model }}
              className="truncate text-[15px] font-semibold text-ink transition-colors group-hover:text-brand-ink"
              title={model.model}
            >
              {model.model}
            </Link>
            <CopyModelButton model={model.model} />
          </div>
        </div>

        {/* Subtitle: Vendor + trust signals */}
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-caption text-ink-3">
          {vendorLabel(origin, vendorMeta)}
          {model.official_available ? (
            <span className="rounded-full bg-brand-soft px-1.5 py-px text-[10px] font-medium text-brand-ink">
              {copy.pages.models.trust.officialDirect}
            </span>
          ) : null}
          {(model.rating_count ?? 0) > 0 ? (
            <RatingBadge
              average={model.rating_avg ?? 0}
              count={model.rating_count ?? 0}
            />
          ) : null}
        </p>
        <CapabilityBadges
          model={model.model}
          capabilities={model.capabilities}
          className="mt-2"
        />

        {/* Pricing Rows */}
        <div className="mt-4">
          {!onSale ? (
            <p className="text-meta text-ink-3">暂未开售</p>
          ) : perCallMicro > 0 ? (
            <p className="text-body font-medium text-ink">
              按次 {formatYuan(perCallMicro)} / 次
            </p>
          ) : prices ? (
            <>
              <PriceRows prices={prices} basePrices={discount ? basePrices : undefined} />
              {discount ? (
                <div className="mt-2">
                  <span className="inline-flex items-center rounded-full tint-brand px-2 py-0.5 text-caption font-medium ring-1 ring-inset ring-[var(--tint-ring)]">
                    省 {discount}%
                  </span>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-meta text-ink-3">{copy.common.none}</p>
          )}
        </div>
      </div>

      {/* Card Bottom: SLA / Metrics & Footer */}
      <div className="mt-5 pt-3 border-t border-line/60 space-y-2">
        <SlaBar model={model.model} metrics={model.metrics} />

        {/* Latency & Throughput footer */}
        <div className="flex items-center justify-between text-caption text-ink-3">
          <LatencyThroughput
            metrics={model.metrics}
            contextLength={model.context_length}
            channelCount={channelCount}
          />

          <div className="ml-2 flex shrink-0 items-center gap-1.5">
            {select ? (
              <button
                type="button"
                aria-pressed={select.selected}
                aria-label={select.selected ? compare.remove : compare.add}
                disabled={select.disabled && !select.selected}
                onClick={select.onToggle}
                className={cn(
                  'inline-flex h-7 items-center rounded-md border px-2 text-caption font-medium transition-colors',
                  select.selected
                    ? 'border-brand bg-brand-soft text-brand-ink'
                    : 'border-line bg-white text-ink-2 hover:border-line-strong hover:text-ink',
                  select.disabled && !select.selected && 'cursor-not-allowed opacity-50',
                )}
              >
                {select.selected ? compare.selectedLabel : compare.toggle}
              </button>
            ) : null}
            {showAddToKey && (
              <div onClick={(e) => e.stopPropagation()}>
                <AddToKeyMenu model={model.model} hasSupply={model.listing_count > 0} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
