import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'

import { copy } from '@/copy'
import { isOnSale, squareModelsQuery, useSquareModelDetails } from '@/features/market/api'
import { capabilitiesOf, type CapabilityKey } from '@/features/market/capabilities'
import { ModelCard } from '@/features/market/ModelCard'
import { COMPARE_MAX, ModelCompareDialog } from '@/features/market/ModelCompare'
import { filterPickerModels } from '@/features/market/ModelPicker'
import { ModelTable, originVendorOf } from '@/features/market/model-table'
import { QueryError } from '@/features/market/query-error'
import { VendorPills } from '@/features/market/VendorPills'
import { toVendorLookup, vendorLogo, vendorOptions } from '@/features/market/vendors'
import { vendorsQuery } from '@/features/seller/api'
import { cn } from '@/lib/cn'
import { formatYuan } from '@/lib/money'
import {
  Button,
  Empty,
  Icon,
  Input,
  PageContainer,
  PageHeader,
  Segmented,
  Skeleton,
  buttonClasses,
} from '@/ui'
import type { SquareModel, SquareTierPrices } from '@/features/market/api'

type SortKey = 'price' | 'success' | 'latency'
type ViewMode = 'cards' | 'table'

interface ModelsSearch {
  vendor?: string
  q?: string
  sort?: SortKey
  official?: boolean
  free?: boolean
  view?: ViewMode
  caps?: string
}

const searchSchema = (search: Record<string, unknown>): ModelsSearch => {
  const vendor = typeof search.vendor === 'string' ? search.vendor.trim() : ''
  const q = typeof search.q === 'string' ? search.q : ''
  const sort =
    search.sort === 'price' || search.sort === 'success' || search.sort === 'latency'
      ? search.sort
      : undefined
  const view = search.view === 'table' || search.view === 'cards' ? search.view : undefined
  return {
    ...(vendor ? { vendor } : {}),
    ...(q.trim() ? { q } : {}),
    ...(sort ? { sort } : {}),
    ...(search.official === true ? { official: true } : {}),
    ...(search.free === true ? { free: true } : {}),
    ...(view ? { view } : {}),
    ...(typeof search.caps === 'string' && search.caps.trim() ? { caps: search.caps } : {}),
  }
}

export const Route = createFileRoute('/models/')({
  validateSearch: searchSchema,
  component: ModelsPage,
})

/**
 * A model that belongs to the plaza. The plaza is sold by the platform's own
 * channels, so its models carry no seller listing; the backend computes the
 * rule (switched on, priced, served by an enabled channel).
 */
function isPlazaModel(row: SquareModel): boolean {
  return row.on_plaza === true
}

/**
 * The market view lists one row per standard model that has supply. Plaza
 * models are platform-sold and carry no seller listing, so only the official
 * view keeps them — exactly the models the plaza page showed before the two
 * merged.
 */
function uniqueByModel(rows: SquareModel[], includePlaza: boolean): SquareModel[] {
  const byModel = new Map<string, SquareModel>()
  for (const row of rows) {
    const hasSupply = (row.channel_count ?? 0) > 0 || (row.listing_count ?? 0) > 0
    if (!hasSupply && !(includePlaza && isPlazaModel(row))) continue
    const current = byModel.get(row.model)
    if (!current || row.listing_count > current.listing_count) byModel.set(row.model, row)
  }
  return Array.from(byModel.values())
}

function currentPrices(model: SquareModel): SquareTierPrices | undefined {
  return model.prices.flat
}

function inputMicro(model: SquareModel): number | null {
  const price = currentPrices(model)
  if (!price) return null
  const value = Number(price.input_micro_per_mtok)
  return Number.isFinite(value) ? value : null
}

function FlatPriceNote() {
  return (
    <div className="mb-6 glass-inset px-4 py-3 text-meta text-ink-2">
      {copy.pages.models.flatPriceNote}
    </div>
  )
}

function FilterPill({
  active,
  children,
  onClick,
}: {
  active: boolean
  children: React.ReactNode
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={
        active
          ? 'shrink-0 whitespace-nowrap rounded-lg bg-brand-soft px-3 py-1.5 text-meta font-medium text-brand-ink'
          : 'shrink-0 whitespace-nowrap rounded-lg border border-line px-3 py-1.5 text-meta text-ink-2 transition-colors hover:border-line-strong hover:text-ink'
      }
    >
      {children}
    </button>
  )
}

const LONG_CONTEXT_MIN = 128_000
type CapFilter = CapabilityKey | 'longctx'
const CAP_FILTERS = ['reasoning', 'vision', 'tools', 'longctx'] as const

/** Backend pool tags win when present; name heuristics fill the gaps. */
function rowCapabilities(row: SquareModel): Set<string> {
  const tags = new Set<string>(capabilitiesOf(row.model))
  for (const cap of row.capabilities ?? []) tags.add(cap)
  return tags
}

function matchesCaps(row: SquareModel, selected: readonly CapFilter[]): boolean {
  if (selected.length === 0) return true
  const tags = rowCapabilities(row)
  return selected.some((cap) => {
    if (cap === 'longctx') return (row.context_length ?? 0) >= LONG_CONTEXT_MIN
    return tags.has(cap)
  })
}

export function ModelsPage() {
  const modelsCopy = copy.pages.models
  const navigate = useNavigate()
  const search = Route.useSearch()
  const vendor = search.vendor ?? null
  const query = (search.q ?? '').trim()
  const sort = search.sort ?? 'price'
  const officialOnly = Boolean(search.official)
  const freeOnly = Boolean(search.free)
  const view = search.view ?? 'cards'
  const selectedCaps = useMemo(
    () =>
      (search.caps ?? '')
        .split(',')
        .filter((cap): cap is CapFilter => (CAP_FILTERS as readonly string[]).includes(cap)),
    [search.caps],
  )

  const models = useQuery(squareModelsQuery())
  const vendors = useQuery(vendorsQuery())
  const [searchInput, setSearchInput] = useState(search.q ?? '')
  const [compareMode, setCompareMode] = useState(false)
  const [compareIds, setCompareIds] = useState<string[]>([])
  const [compareOpen, setCompareOpen] = useState(false)

  useEffect(() => {
    setSearchInput(search.q ?? '')
  }, [search.q])

  // The official view (the former plaza) lists every platform-sold model even
  // when no seller currently offers it; the market view only lists supply.
  const rows = useMemo(
    () => uniqueByModel(models.data ?? [], officialOnly),
    [models.data, officialOnly],
  )
  // In the official view the counts, pills and lowest price must describe the
  // plaza list itself, not every pool row the endpoint returned.
  const baseRows = useMemo(
    () => (officialOnly ? rows.filter(isPlazaModel) : rows),
    [rows, officialOnly],
  )
  const vendorMeta = useMemo(() => toVendorLookup(vendors.data ?? []), [vendors.data])

  const vendorCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of baseRows) {
      const origin = originVendorOf(row)
      counts.set(origin, (counts.get(origin) ?? 0) + 1)
    }
    return counts
  }, [baseRows])

  const pillOptions = useMemo(
    () =>
      vendorOptions(baseRows.map((row) => originVendorOf(row)), vendorMeta).map((option) => ({
        ...option,
        logoUrl: vendorLogo(option.value, vendorMeta),
        count: vendorCounts.get(option.value) ?? 0,
      })),
    [baseRows, vendorMeta, vendorCounts],
  )

  const filtered = useMemo(() => {
    let list = filterPickerModels(baseRows, vendor ?? 'all', search.q ?? '')
    // The official view is the former plaza: the models the operator listed
    // on it, whether or not a seller currently offers them. Requiring
    // seller supply here emptied the plaza, whose models are platform-sold.
    if (freeOnly) list = list.filter((row) => inputMicro(row) === 0)
    if (selectedCaps.length > 0) list = list.filter((row) => matchesCaps(row, selectedCaps))
    return list
  }, [baseRows, vendor, search.q, freeOnly, selectedCaps])

  // Detail queries carry the official price and the per-channel reliability.
  const { details, loading: detailsLoading } = useSquareModelDetails(rows)

  const sorted = useMemo(() => {
    const list = [...filtered]
    switch (sort) {
      case 'success':
        return list.sort(
          (a, b) =>
            (b.metrics?.success_rate_24h_milli ?? -1) - (a.metrics?.success_rate_24h_milli ?? -1),
        )
      case 'latency':
        return list.sort(
          (a, b) =>
            (a.metrics?.latency_ms || Infinity) - (b.metrics?.latency_ms || Infinity),
        )
      case 'price':
      default:
        return list.sort((a, b) => (inputMicro(a) ?? Infinity) - (inputMicro(b) ?? Infinity))
    }
  }, [filtered, sort])

  const lowestPrice = useMemo(() => {
    let lowest: number | null = null
    for (const model of baseRows) {
      // The lowest on-sale price: plaza models count, they are sold by the
      // platform even though no seller lists them.
      if (!isOnSale(model)) continue
      const value = inputMicro(model)
      if (value === null) continue
      if (lowest === null || value < lowest) lowest = value
    }
    return lowest
  }, [baseRows])

  // Comparison keeps its own list, independent of the current filter: a model
  // picked before a filter change stays selected until it is removed.
  const compareModels = useMemo(
    () =>
      compareIds.flatMap((id) => {
        const row = rows.find((candidate) => candidate.model === id)
        return row ? [row] : []
      }),
    [compareIds, rows],
  )

  function toggleCompare(model: string) {
    setCompareIds((current) =>
      current.includes(model)
        ? current.filter((id) => id !== model)
        : current.length < COMPARE_MAX
          ? [...current, model]
          : current,
    )
  }

  function leaveCompareMode() {
    setCompareMode(false)
    setCompareIds([])
    setCompareOpen(false)
  }

  const hasFilters = vendor !== null || query.length > 0 || officialOnly || freeOnly || selectedCaps.length > 0
  const hasSort = sort !== 'price'

  function patchSearch(patch: Partial<ModelsSearch>) {
    void navigate({
      to: '/models',
      search: (previous) => {
        const next: Record<string, unknown> = { ...previous, ...patch }
        for (const key of Object.keys(next)) {
          if (next[key] === undefined || next[key] === '' || next[key] === false) {
            delete next[key]
          }
        }
        return next as ModelsSearch
      },
      replace: true,
      resetScroll: false,
    })
  }

  function selectVendor(next: string | null) {
    patchSearch({ vendor: next ?? undefined })
  }

  function updateSearch(value: string) {
    setSearchInput(value)
    patchSearch({ q: value.trim() ? value : undefined })
  }

  function clearFilters() {
    setSearchInput('')
    void navigate({ to: '/models', search: {}, resetScroll: false })
  }

  return (
    <PageContainer className="py-12 sm:py-16">
      <PageHeader
        title={modelsCopy.title}
        lead={
          detailsLoading
            ? modelsCopy.count(baseRows.length)
            : modelsCopy.leadSummary(
                baseRows.length,
                lowestPrice === null ? null : formatYuan(lowestPrice),
              )
        }
        className="border-b-0 pb-0"
      />

      <div className="mt-6">
        <FlatPriceNote />
      </div>

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1">
          <VendorPills
            options={pillOptions}
            active={vendor}
            onSelect={selectVendor}
            allLabel={modelsCopy.allVendors}
            allCount={baseRows.length}
            ariaLabel={modelsCopy.vendorAria}
          />
          <div className="mt-3 flex flex-nowrap items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] lg:flex-wrap lg:overflow-visible lg:pb-0 [&::-webkit-scrollbar]:hidden">
            <span className="shrink-0 whitespace-nowrap text-meta text-ink-3">
              {modelsCopy.filters.sort}
            </span>
            {(
              [
                ['price', modelsCopy.filters.sortPrice],
                ['success', modelsCopy.filters.sortSuccess],
                ['latency', modelsCopy.filters.sortLatency],
              ] as const
            ).map(([value, label]) => (
              <FilterPill
                key={value}
                active={sort === value}
                onClick={() => patchSearch({ sort: value === 'price' ? undefined : value })}
              >
                {label}
              </FilterPill>
            ))}
            <FilterPill active={officialOnly} onClick={() => patchSearch({ official: !officialOnly || undefined })}>
              {modelsCopy.filters.officialOnly}
            </FilterPill>
            <FilterPill active={freeOnly} onClick={() => patchSearch({ free: !freeOnly || undefined })}>
              {modelsCopy.filters.freeOnly}
            </FilterPill>
            <span className="shrink-0 whitespace-nowrap pl-2 text-meta text-ink-3" title={modelsCopy.filters.capHint}>
              {modelsCopy.filters.capabilities}
            </span>
            {(
              [
                ['reasoning', modelsCopy.filters.capReasoning],
                ['vision', modelsCopy.filters.capVision],
                ['tools', modelsCopy.filters.capTools],
                ['longctx', modelsCopy.filters.capLongContext],
              ] as const
            ).map(([value, label]) => (
              <FilterPill
                key={value}
                active={selectedCaps.includes(value)}
                onClick={() => {
                  const next = selectedCaps.includes(value)
                    ? selectedCaps.filter((cap) => cap !== value)
                    : [...selectedCaps, value]
                  patchSearch({ caps: next.length > 0 ? next.join(',') : undefined })
                }}
              >
                {label}
              </FilterPill>
            ))}
          </div>
        </div>

        {/* On mobile the search box comes first; filters and sorting follow.
            The view toggle is hidden because cards are the only usable layout
            at this width. */}
        <div className="order-first flex w-full flex-col gap-3 shrink-0 sm:flex-row sm:items-center lg:order-none lg:w-auto">
          <button
            type="button"
            aria-pressed={compareMode}
            aria-label={modelsCopy.compare.toggleAria}
            onClick={() => (compareMode ? leaveCompareMode() : setCompareMode(true))}
            className={cn(
              'inline-flex h-10 items-center justify-center gap-1.5 rounded-md border px-3 text-meta font-medium transition-colors sm:h-9',
              compareMode
                ? 'border-brand bg-brand-soft text-brand-ink'
                : 'border-line bg-white text-ink-2 hover:border-line-strong hover:text-ink',
            )}
          >
            <Icon name="sort" size={14} />
            {modelsCopy.compare.toggle}
          </button>
          <Segmented
            size="sm"
            ariaLabel={modelsCopy.view.aria}
            value={view}
            disabled={compareMode}
            onChange={(next) => patchSearch({ view: next === 'cards' ? undefined : 'table' })}
            options={[
              { value: 'cards', label: modelsCopy.view.cards },
              { value: 'table', label: modelsCopy.view.table },
            ]}
            className="hidden sm:inline-flex"
          />

          <div className="relative w-full sm:w-[240px]">
            <Icon
              name="search"
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-3"
            />
            <Input
              type="search"
              value={searchInput}
              onChange={(event) => updateSearch(event.target.value)}
              placeholder={modelsCopy.searchPlaceholder}
              aria-label={modelsCopy.searchAria}
              className="h-10 rounded-full pl-10 text-body"
            />
          </div>
        </div>
      </div>

      <div className="mt-6">
        {models.isError ? (
          <QueryError
            title={modelsCopy.error.title}
            reason={modelsCopy.error.reason}
            onRetry={() => void models.refetch()}
            retrying={models.isFetching}
          />
        ) : models.isPending ? (
          view === 'cards' ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: 8 }, (_, idx) => (
                <div
                  key={idx}
                  className="flex h-64 flex-col justify-between rounded-lg border border-line p-5"
                  aria-hidden="true"
                >
                  <div className="space-y-3">
                    <div className="flex items-center gap-2.5">
                      <Skeleton className="h-5.5 w-5.5 rounded" />
                      <Skeleton className="h-4 w-32 rounded" />
                    </div>
                    <Skeleton className="h-3 w-16 rounded" />
                    <div className="mt-4 space-y-2">
                      <Skeleton className="h-4 w-44 rounded" />
                      <Skeleton className="h-4 w-40 rounded" />
                      <Skeleton className="h-4 w-32 rounded" />
                    </div>
                  </div>
                  <Skeleton className="h-3.5 w-full rounded" />
                </div>
              ))}
            </div>
          ) : (
            <ModelTable models={[]} loading skeletonRows={8} />
          )
        ) : baseRows.length === 0 ? (
          <Empty
            title={modelsCopy.empty.title}
            reason={modelsCopy.empty.reason}
            next={modelsCopy.empty.next}
            action={
              <div className="flex flex-wrap gap-2">
                <Link to="/docs" className={buttonClasses('secondary', 'md')}>
                  {copy.actions.viewDocs}
                </Link>
                <Link to="/share" className={buttonClasses('primary', 'md')}>
                  {copy.actions.becomeSeller}
                </Link>
              </div>
            }
          />
        ) : sorted.length === 0 ? (
          <Empty
            title={modelsCopy.filteredEmpty.title}
            reason={modelsCopy.filteredEmpty.reason}
            next={modelsCopy.filteredEmpty.next}
            action={
              <Button variant="secondary" size="md" onClick={clearFilters}>
                {modelsCopy.filters.clear}
              </Button>
            }
          />
        ) : (
          <>
            {hasFilters || hasSort ? (
              <p className="mb-3 text-meta text-ink-3">
                {modelsCopy.filteredCount(sorted.length, baseRows.length)}
              </p>
            ) : null}
            {view === 'cards' || compareMode ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {sorted.map((model) => (
                  <ModelCard
                    key={model.model}
                    model={model}
                    detail={details.get(model.model)}
                    vendorMeta={vendorMeta}
                    showAddToKey
                    select={
                      compareMode
                        ? {
                            selected: compareIds.includes(model.model),
                            disabled: compareIds.length >= COMPARE_MAX,
                            onToggle: () => toggleCompare(model.model),
                          }
                        : undefined
                    }
                  />
                ))}
              </div>
            ) : (
              <ModelTable
                models={sorted}
                details={details}
                detailsLoading={detailsLoading}
                vendorMeta={vendorMeta}
                showAddToKey
                minWidth={1080}
              />
            )}
          </>
        )}
      </div>

      <p className="mt-4 text-meta text-ink-3">{modelsCopy.priceNote}</p>

      {compareMode ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
          <div className="pointer-events-auto nav-capsule flex w-full max-w-[680px] flex-wrap items-center gap-2 rounded-lg p-2">
            <span className="px-2 text-meta font-medium text-ink">
              {modelsCopy.compare.selected(compareIds.length, COMPARE_MAX)}
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {compareModels.map((model) => (
                <button
                  key={model.model}
                  type="button"
                  onClick={() => toggleCompare(model.model)}
                  aria-label={`${modelsCopy.compare.remove} ${model.model}`}
                  className="inline-flex max-w-[180px] items-center gap-1 rounded-md bg-bg-soft px-2 py-1 text-caption text-ink-2 transition-colors hover:text-ink"
                >
                  <span className="truncate">{model.model}</span>
                  <Icon name="close" size={12} />
                </button>
              ))}
            </div>
            <Button
              size="sm"
              disabled={compareModels.length < 2}
              title={compareModels.length < 2 ? modelsCopy.compare.startHint : undefined}
              onClick={() => setCompareOpen(true)}
            >
              {modelsCopy.compare.start}
            </Button>
            <Button variant="ghost" size="sm" onClick={leaveCompareMode}>
              {modelsCopy.compare.clear}
            </Button>
          </div>
        </div>
      ) : null}

      <ModelCompareDialog
        open={compareOpen}
        onOpenChange={setCompareOpen}
        models={compareModels}
        vendorMeta={vendorMeta}
      />
    </PageContainer>
  )
}
