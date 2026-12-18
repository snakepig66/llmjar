/**
 * Payout account validation and display helpers.
 *
 * USDT rules mirror the backend (marketplace/seller.go): a TRC20 address is a
 * 34-character Base58 string starting with T (case-sensitive), and an ERC20
 * address is 0x followed by 40 hex characters (lower-cased on save).
 */

import { copy } from '@/copy'

import type { PayoutNetwork } from './api'

const TRC20_BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** Trim and lower-case a USDT network; anything except trc20/erc20 -> null. */
export function normalizePayoutNetwork(raw: string | null | undefined): PayoutNetwork | null {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'trc20':
      return 'trc20'
    case 'erc20':
      return 'erc20'
    default:
      return null
  }
}

/** Canonical USDT address for the selected network, or null when invalid. */
export function normalizeUsdtAddress(network: PayoutNetwork, raw: string): string | null {
  const address = raw.trim()
  if (network === 'trc20') {
    if (address.length !== 34 || !address.startsWith('T')) return null
    for (const char of address.slice(1)) {
      if (!TRC20_BASE58.includes(char)) return null
    }
    return address
  }
  const lower = address.toLowerCase()
  if (lower.length !== 42 || !lower.startsWith('0x')) return null
  if (!/^[0-9a-f]{40}$/.test(lower.slice(2))) return null
  return lower
}

/** Human label for one payout channel; unknown channels fall back to alipay. */
export function payoutChannelLabel(channel: string | undefined): string {
  const labels = copy.pages.sellerPayouts.accountCard
  if (channel === 'wechat') return labels.channelWechat
  if (channel === 'usdt') return labels.channelUsdt
  return labels.channelAlipay
}

/** Display label for a USDT network; unknown values render as-is. */
export function payoutNetworkLabel(network: string | undefined): string {
  const labels = copy.pages.sellerPayouts.accountCard.networks as Record<string, string>
  return labels[network ?? ''] ?? (network ?? '')
}
