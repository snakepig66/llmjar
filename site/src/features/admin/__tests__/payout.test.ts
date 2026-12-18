import { describe, expect, it } from 'vitest'

import { normalizeAdminPayout } from '../api'

describe('normalizeAdminPayout', () => {
  it('keeps the USDT network from snake_case and Go-shaped payloads', () => {
    const snake = normalizeAdminPayout({
      id: 7,
      seller_id: 10023,
      amount_micro: 50_000_000,
      status: 'pending',
      payout_channel: 'usdt',
      payout_network: 'trc20',
      payout_name: '张三',
      payout_account: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    })
    expect(snake.payout_channel).toBe('usdt')
    expect(snake.payout_network).toBe('trc20')

    const goShaped = normalizeAdminPayout({
      ID: 8,
      SellerID: 10024,
      AmountMicro: 60_000_000,
      Status: 'approved',
      PayoutChannel: 'usdt',
      PayoutNetwork: 'erc20',
      PayoutName: '李四',
      PayoutAccount: '0xabcdef0123456789abcdef0123456789abcdef01',
    })
    expect(goShaped.payout_channel).toBe('usdt')
    expect(goShaped.payout_network).toBe('erc20')
  })
})
