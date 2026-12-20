/**
 * 渠道靓号面板（GET /api/user/vanity、/api/user/vanity/quote、
 * POST /api/user/vanity/purchase）。
 *
 * 输入号码后立刻向后端要报价：价格与分档完全由运营配置决定，前端只展示后端
 * 给出的是否可售、价格与规律，不自行定价。购买成功后失效靓号与渠道查询，让
 * 列表里的渠道立刻显示新号码。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'
import { formatCount } from '@/features/console/format'

import { sellerListingsQuery, type SellerListing } from './api'
import { SectionHeading, selectClass } from './components'
import {
  fetchVanityQuote,
  purchaseVanity,
  validateVanityNumberInput,
  vanityErrorMessage,
  vanityNumbersQuery,
} from './vanity-api'

const vanity = copy.pages.sellerVanity

function patternLabel(pattern: string): string {
  const known = vanity.patterns as Record<string, string | undefined>
  return known[pattern] ?? pattern
}

export function VanityPanel() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const numbersQuery = useQuery(vanityNumbersQuery())
  const listingsQuery = useQuery(sellerListingsQuery())
  const [number, setNumber] = useState('')
  const [listingId, setListingId] = useState('')
  const [error, setError] = useState<string | null>(null)

  const trimmed = number.trim()
  const validation = validateVanityNumberInput(trimmed)
  const quoteQuery = useQuery({
    queryKey: ['vanity', 'quote', trimmed],
    queryFn: () => fetchVanityQuote(trimmed),
    enabled: validation === null,
    staleTime: 5_000,
  })

  const buy = useMutation({
    mutationFn: purchaseVanity,
    onSuccess: (result) => {
      toast.show({ title: vanity.bought(result.number.number), tone: 'success' })
      setNumber('')
      setListingId('')
      void queryClient.invalidateQueries({ queryKey: ['vanity'] })
      void queryClient.invalidateQueries({ queryKey: sellerListingsQuery().queryKey })
    },
    onError: (mutationError) => {
      toast.show({ title: vanityErrorMessage(mutationError), tone: 'error' })
    },
  })

  const listings: SellerListing[] = listingsQuery.data ?? []
  const quote = quoteQuery.data
  const canBuy = Boolean(quote?.for_sale) && !buy.isPending

  const validationMessage =
    error ??
    (validation === 'empty'
      ? null
      : validation === 'digits'
        ? vanity.validation.digits
        : validation === 'length'
          ? vanity.validation.length
          : null)

  return (
    <section className="glass rounded-lg p-5">
      <SectionHeading title={vanity.title} lead={vanity.hint} />
      <div className="mt-4 space-y-5">
        <form
          className="flex flex-wrap items-end gap-3"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (validation !== null) {
              setError(validation === 'digits' ? vanity.validation.digits : vanity.validation.length)
              return
            }
            setError(null)
            buy.mutate({ number: trimmed, listing_id: listingId === '' ? 0 : Number(listingId) })
          }}
        >
          <div className="min-w-[10rem] flex-1">
            <label className="mb-2 block text-body font-medium text-ink" htmlFor="vanity-number">
              {vanity.numberLabel}
            </label>
            <Input
              id="vanity-number"
              mono
              inputMode="numeric"
              placeholder={vanity.numberPlaceholder}
              value={number}
              invalid={Boolean(validationMessage)}
              onChange={(event) => {
                setNumber(event.target.value)
                setError(null)
              }}
            />
            <p className="mt-1 text-meta leading-5 text-ink-3">{vanity.numberHint}</p>
            {validationMessage ? (
              <p className="mt-1 text-meta text-danger" role="alert">
                {validationMessage}
              </p>
            ) : null}
          </div>
          <div className="min-w-[10rem] flex-1">
            <label className="mb-2 block text-body font-medium text-ink" htmlFor="vanity-listing">
              {vanity.listingLabel}
            </label>
            <select
              id="vanity-listing"
              className={selectClass}
              value={listingId}
              onChange={(event) => setListingId(event.target.value)}
            >
              <option value="">{vanity.listingUnbound}</option>
              {listings.map((listing) => (
                <option key={listing.id} value={String(listing.id)}>
                  {`${listing.label || `#${listing.id}`} · ${listing.vendor}`}
                </option>
              ))}
            </select>
            <p className="mt-1 text-meta leading-5 text-ink-3">{vanity.listingHint}</p>
          </div>
          <Button disabled={!canBuy} type="submit">
            {buy.isPending ? vanity.buying : vanity.buy}
          </Button>
        </form>

        <div className="glass-inset p-4 text-meta leading-6 text-ink-2">
          <p className="font-medium text-ink">{vanity.quote}</p>
          {quote ? (
            <div className="mt-1 space-y-1">
              <p className="tabular-nums">
                {vanity.quoteTier(patternLabel(quote.pattern), quote.tier_name || vanity.quoteNotForSale)}
              </p>
              {!quote.available ? (
                <p className="text-danger">{vanity.quoteUnavailable}</p>
              ) : quote.for_sale ? (
                <p className="tabular-nums font-medium text-ink">
                  {vanity.quotePrice(`${formatCount(quote.price_sc)} SC`)}
                </p>
              ) : (
                <p className="text-ink-3">{vanity.quoteNotForSale}</p>
              )}
            </div>
          ) : (
            <p className="mt-1 text-ink-3">{vanity.quoteEmpty}</p>
          )}
        </div>

        <div>
          <p className="text-body font-medium text-ink">{vanity.ownedTitle}</p>
          <p className="mt-1 text-meta leading-5 text-ink-3">{vanity.ownedHint}</p>
          {numbersQuery.isPending ? null : numbersQuery.isError ? (
            <p className="mt-2 text-meta text-danger">{vanityErrorMessage(numbersQuery.error)}</p>
          ) : (numbersQuery.data ?? []).length === 0 ? (
            <p className="mt-2 text-meta text-ink-3">{vanity.ownedEmpty}</p>
          ) : (
            <div className="mt-3">
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>{vanity.columns.number}</TableHeaderCell>
                    <TableHeaderCell>{vanity.columns.pattern}</TableHeaderCell>
                    <TableHeaderCell>{vanity.columns.listing}</TableHeaderCell>
                    <TableHeaderCell>{vanity.columns.price}</TableHeaderCell>
                    <TableHeaderCell>{vanity.columns.createdAt}</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {(numbersQuery.data ?? []).map((row) => {
                    const bound = listings.find((listing) => listing.id === row.listing_id)
                    return (
                      <TableRow key={row.id}>
                        <TableCell>
                          <span className="font-mono tabular-nums text-ink">{row.number}</span>
                        </TableCell>
                        <TableCell>
                          <Tag tone="neutral">{patternLabel(row.pattern)}</Tag>
                        </TableCell>
                        <TableCell className="text-ink-3">
                          {bound ? bound.label || `#${bound.id}` : vanity.unbound}
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {`${formatCount(row.price_sc)} SC`}
                        </TableCell>
                        <TableCell className="tabular-nums text-ink-3">
                          {formatDateTime(row.created_at)}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
