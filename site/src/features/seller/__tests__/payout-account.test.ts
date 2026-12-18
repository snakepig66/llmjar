import { describe, expect, it } from 'vitest'

import { ApiError } from '@/lib/api'

import { sellerErrorMessage } from '../errors'
import {
  normalizePayoutNetwork,
  normalizeUsdtAddress,
  payoutChannelLabel,
  payoutNetworkLabel,
} from '../payout-account'

const TRC20 = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const ERC20_MIXED = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'
const ERC20_LOWER = '0xabcdef0123456789abcdef0123456789abcdef01'

describe('normalizePayoutNetwork', () => {
  it('accepts trc20 and erc20 case-insensitively and trims whitespace', () => {
    expect(normalizePayoutNetwork(' TRC20 ')).toBe('trc20')
    expect(normalizePayoutNetwork('Erc20')).toBe('erc20')
  })

  it('rejects unknown or empty networks', () => {
    expect(normalizePayoutNetwork('bep20')).toBeNull()
    expect(normalizePayoutNetwork('')).toBeNull()
    expect(normalizePayoutNetwork(undefined)).toBeNull()
  })
})

describe('normalizeUsdtAddress', () => {
  it('keeps a valid TRC20 address case-sensitive and trims whitespace', () => {
    expect(normalizeUsdtAddress('trc20', `  ${TRC20}  `)).toBe(TRC20)
  })

  it('rejects TRC20 addresses with the wrong prefix, length or alphabet', () => {
    expect(normalizeUsdtAddress('trc20', `t${TRC20.slice(1)}`)).toBeNull()
    expect(normalizeUsdtAddress('trc20', TRC20.slice(0, 33))).toBeNull()
    expect(normalizeUsdtAddress('trc20', `T${'0'.repeat(33)}`)).toBeNull()
  })

  it('lower-cases a valid ERC20 address', () => {
    expect(normalizeUsdtAddress('erc20', ERC20_MIXED)).toBe(ERC20_LOWER)
  })

  it('rejects ERC20 addresses with the wrong prefix, length or non-hex characters', () => {
    expect(normalizeUsdtAddress('erc20', ERC20_MIXED.slice(2))).toBeNull()
    expect(normalizeUsdtAddress('erc20', '0x1234')).toBeNull()
    expect(normalizeUsdtAddress('erc20', `0x${'g'.repeat(40)}`)).toBeNull()
  })

  it('rejects an address that belongs to the other network', () => {
    expect(normalizeUsdtAddress('trc20', ERC20_MIXED)).toBeNull()
    expect(normalizeUsdtAddress('erc20', TRC20)).toBeNull()
  })
})

describe('payout labels', () => {
  it('names every supported payout channel', () => {
    expect(payoutChannelLabel('wechat')).toBe('微信支付')
    expect(payoutChannelLabel('alipay')).toBe('支付宝')
    expect(payoutChannelLabel('usdt')).toBe('USDT')
  })

  it('names USDT networks and keeps unknown values visible', () => {
    expect(payoutNetworkLabel('trc20')).toBe('TRC20')
    expect(payoutNetworkLabel('erc20')).toBe('ERC20')
    expect(payoutNetworkLabel('bep20')).toBe('bep20')
    expect(payoutNetworkLabel(undefined)).toBe('')
  })
})

describe('sellerErrorMessage for USDT payout errors', () => {
  it('maps address, network and channel validation failures to Chinese copy', () => {
    expect(
      sellerErrorMessage(
        new ApiError(400, undefined, 'payout_account is not a valid address for the selected network'),
      ),
    ).toContain('USDT 地址格式不正确')
    expect(
      sellerErrorMessage(
        new ApiError(400, undefined, 'payout_network must be trc20 or erc20 for usdt'),
      ),
    ).toContain('USDT 网络')
    expect(
      sellerErrorMessage(
        new ApiError(400, undefined, 'payout_channel must be alipay, wechat or usdt'),
      ),
    ).toContain('收款方式')
  })
})
