/**
 * Affiliate / referral endpoints.
 *
 * Reward accounting stays in quota units (same unit as user.quota / aff_quota).
 * The backend also returns *_amount (quota / quota_per_unit) for convenience;
 * this module converts quota to integer micro-yuan so every money display goes
 * through lib/money.ts formatYuan(), and converts a typed yuan amount back to
 * quota for the transfer endpoint.
 */
import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

const MICRO_PER_YUAN = 1_000_000

export interface AffInvitee {
  alias: string
  registered_at: number
  status: string
  topup_status: string
  topup_count: number
  total_topup_quota: number
  total_topup_amount: number
}

export interface AffInviteePage {
  page: number
  page_size: number
  total: number
  quota_per_unit: number
  items: AffInvitee[]
}

export interface AffRebateRecord {
  id: number
  invitee_alias: string
  base_quota: number
  base_amount: number
  rebate_quota: number
  rebate_amount: number
  percent: number
  created_at: number
}

export interface AffRebateSummary {
  invitee_count: number
  total_topup_quota: number
  total_topup_amount: number
  total_rebate_quota: number
  total_rebate_amount: number
  pending_quota: number
  history_quota: number
  rebate_percent: number
  rebate_enabled: boolean
  quota_per_unit: number
}

export interface AffBonusPage {
  summary: AffRebateSummary | null
  page: number
  page_size: number
  total: number
  items: AffRebateRecord[]
}

/** Internal quota -> integer micro-yuan (display). Invalid input -> 0. */
export function quotaToMicro(quota: number, quotaPerUnit: number): number {
  if (!Number.isFinite(quota) || !Number.isFinite(quotaPerUnit) || quotaPerUnit <= 0) return 0
  return Math.round((quota / quotaPerUnit) * MICRO_PER_YUAN)
}

/** Integer micro-yuan -> internal quota (for aff_transfer). Invalid input -> 0. */
export function microToQuota(micro: number, quotaPerUnit: number): number {
  if (!Number.isFinite(micro) || !Number.isFinite(quotaPerUnit) || quotaPerUnit <= 0) return 0
  return Math.round((micro / MICRO_PER_YUAN) * quotaPerUnit)
}

/**
 * GET /user/aff — resolves the caller's own invite code, generating one on
 * the backend when the account does not have one yet.
 */
export const affCodeQuery = () =>
  queryOptions({
    queryKey: ['console', 'aff', 'code'],
    queryFn: () => api.get<string>('/user/aff'),
    staleTime: Infinity,
  })

/** GET /user/aff/invitees — masked invitees with cumulative top-up stats. */
export const affInviteesQuery = (page: number, pageSize: number) =>
  queryOptions({
    queryKey: ['console', 'aff', 'invitees', page, pageSize],
    queryFn: () =>
      api.get<AffInviteePage>('/user/aff/invitees', {
        query: { p: page, page_size: pageSize },
      }),
    staleTime: 15_000,
  })

/** GET /user/aff/bonus — lifetime rebate summary plus one page of records. */
export const affBonusQuery = (page: number, pageSize: number) =>
  queryOptions({
    queryKey: ['console', 'aff', 'bonus', page, pageSize],
    queryFn: () =>
      api.get<AffBonusPage>('/user/aff/bonus', {
        query: { p: page, page_size: pageSize },
      }),
    staleTime: 15_000,
  })

/** POST /user/aff_transfer — move quota units of pending reward into the wallet. */
export async function transferAffQuota(quota: number): Promise<void> {
  await api.post<unknown>('/user/aff_transfer', { quota })
}
