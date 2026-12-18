/**
 * Per-listing caller blocklist (ShareLLM caller-blocks).
 *
 * Backend contract (marketplace/caller_blocks.go):
 *  - GET    /marketplace/seller/listings/:id/caller-blocks      -> { blocks: [...] }
 *  - POST   /marketplace/seller/listings/:id/caller-blocks      -> { buyer_code, note }
 *  - DELETE /marketplace/seller/listings/:id/caller-blocks/:code
 *
 * buyer_code is the seller-scoped anonymous buyer alias: exactly eight
 * hexadecimal characters, normalized to lower case before it is sent.
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

export interface ListingCallerBlock {
  id: number
  listing_id: number
  buyer_code: string
  note: string
  created_at: string
}

const BUYER_CODE_RE = /^[0-9a-f]{8}$/
const NOTE_MAX_LENGTH = 255

/** Trim surrounding whitespace and lower-case, matching the backend. */
export function normalizeCallerCode(raw: string): string {
  return raw.trim().toLowerCase()
}

/** True when the normalized value is exactly eight lower-case hex chars. */
export function isValidCallerCode(raw: string): boolean {
  return BUYER_CODE_RE.test(normalizeCallerCode(raw))
}

export function isCallerNoteTooLong(raw: string): boolean {
  return raw.trim().length > NOTE_MAX_LENGTH
}

function callerBlocksPath(listingId: number): string {
  return `/marketplace/seller/listings/${encodeURIComponent(String(listingId))}/caller-blocks`
}

export const sellerListingCallerBlocksQuery = (listingId: number) =>
  queryOptions({
    queryKey: ['marketplace', 'seller', 'listing', listingId, 'caller-blocks'],
    queryFn: async (): Promise<ListingCallerBlock[]> => {
      const data = await api.get<{ blocks?: ListingCallerBlock[] } | null>(
        callerBlocksPath(listingId),
      )
      return Array.isArray(data?.blocks) ? data.blocks : []
    },
    enabled: listingId > 0,
    staleTime: 15_000,
  })

export async function addListingCallerBlock(
  listingId: number,
  buyerCode: string,
  note: string,
): Promise<ListingCallerBlock> {
  return api.post<ListingCallerBlock>(callerBlocksPath(listingId), {
    buyer_code: normalizeCallerCode(buyerCode),
    note: note.trim(),
  })
}

export async function removeListingCallerBlock(
  listingId: number,
  buyerCode: string,
): Promise<void> {
  await api.delete<unknown>(
    `${callerBlocksPath(listingId)}/${encodeURIComponent(normalizeCallerCode(buyerCode))}`,
  )
}
