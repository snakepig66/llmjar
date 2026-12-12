import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useMemo, useState } from 'react'

import { copy } from '@/copy'
import { plazaModelsQuery } from '@/features/market/api'
import { ModelCard } from '@/features/market/ModelCard'
import { QueryError } from '@/features/market/query-error'
import { toVendorLookup, vendorLogo, vendorOptions } from '@/features/market/vendors'
import { VendorPills } from '@/features/market/VendorPills'
import { vendorsQuery } from '@/features/seller/api'
import { Empty, Input, PageContainer, PageHeader, Skeleton } from '@/ui'

export const Route = createFileRoute('/plaza')({
  component: PlazaPage,
})

export function PlazaPage() {
  const plazaQuery = useQuery(plazaModelsQuery())
  const vendors = useQuery(vendorsQuery())
  const [search, setSearch] = useState('')
  const [selectedVendor, setSelectedVendor] = useState<string | null>(null)

  const models = plazaQuery.data ?? []
  const vendorMeta = useMemo(() => toVendorLookup(vendors.data ?? []), [vendors.data])

  const vendorCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const model of models) {
      const vendor = model.origin_vendor || model.vendor
      if (vendor) counts.set(vendor, (counts.get(vendor) ?? 0) + 1)
    }
    return counts
  }, [models])

  const pillOptions = useMemo(
    () =>
      vendorOptions(
        models.map((model) => model.origin_vendor || model.vendor),
        vendorMeta,
      ).map((option) => ({
        ...option,
        logoUrl: vendorLogo(option.value, vendorMeta),
        count: vendorCounts.get(option.value) ?? 0,
      })),
    [models, vendorMeta, vendorCounts],
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return models.filter((model) => {
      const vendor = (model.origin_vendor || model.vendor || '').toLowerCase()
      if (selectedVendor && vendor !== selectedVendor.toLowerCase()) return false
      if (q) {
        const nameMatch = model.model.toLowerCase().includes(q)
        const vendorMatch = vendor.includes(q)
        const aliasMatch = model.aliases?.some((alias) => alias.toLowerCase().includes(q)) ?? false
        if (!nameMatch && !vendorMatch && !aliasMatch) return false
      }
      return true
    })
  }, [models, search, selectedVendor])

  return (
    <PageContainer className="py-12 sm:py-16">
      <PageHeader
        title={copy.pages.plaza.title}
        lead={copy.pages.plaza.lead}
        className="border-b-0 pb-0"
      />

      <div className="mt-6 flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1">
          <VendorPills
            options={pillOptions}
            active={selectedVendor}
            onSelect={setSelectedVendor}
            allLabel={copy.pages.plaza.allVendors}
            allCount={models.length}
            ariaLabel={copy.pages.plaza.vendorAria}
          />
        </div>

        {/* On mobile the search box comes first; the vendor row follows. */}
        <div className="order-first w-full shrink-0 lg:order-none lg:w-[240px]">
          <Input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={copy.pages.plaza.searchPlaceholder}
            aria-label={copy.pages.plaza.searchAria}
            className="h-10 text-body"
          />
        </div>
      </div>

      {plazaQuery.isPending ? (
        <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, index) => (
            <Skeleton key={index} className="h-48 rounded-lg" />
          ))}
        </div>
      ) : plazaQuery.isError ? (
        <div className="mt-8">
          <QueryError
            title={copy.pages.plaza.errorTitle}
            reason={copy.pages.plaza.errorReason}
            onRetry={() => void plazaQuery.refetch()}
            retrying={plazaQuery.isFetching}
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-8">
          <Empty title={copy.pages.plaza.empty} reason={copy.pages.plaza.emptyReason} />
        </div>
      ) : (
        <div className="mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filtered.map((model) => (
            <ModelCard key={model.model} model={model} />
          ))}
        </div>
      )}
    </PageContainer>
  )
}
