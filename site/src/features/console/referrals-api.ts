/**
 * Affiliate / referral endpoints. The backend grants the inviter a fixed
 * quota bonus for every user who registers with their ?aff= code; the bonus
 * accrues into aff_quota (微元) and is moved into the spendable wallet
 * balance through the transfer endpoint.
 */
import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

export interface ReferralStats {
  aff_code?: string
  aff_count?: number
  /** Pending reward not yet transferred into the wallet, 微元. */
  aff_quota?: number
  /** Lifetime earned reward, 微元. */
  aff_history_quota?: number
}

/** GET /user/self projected onto the affiliate fields. */
export const referralStatsQuery = () =>
  queryOptions({
    queryKey: ['console', 'referral-stats'],
    queryFn: () => api.get<ReferralStats>('/user/self'),
    staleTime: 30_000,
  })

/**
 * GET /user/aff — resolves the caller's own invite code, generating one on
 * the backend when the account does not have one yet.
 */
export const affCodeQuery = () =>
  queryOptions({
    queryKey: ['console', 'aff-code'],
    queryFn: () => api.get<string>('/user/aff'),
    staleTime: Infinity,
  })

/** POST /user/aff_transfer — move 微元 of pending reward into the wallet. */
export async function transferAffQuota(quotaMicro: number): Promise<void> {
  await api.post<unknown>('/user/aff_transfer', { quota: quotaMicro })
}
