import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import {
  formatSC,
  formatSCDelta,
  scOrderProcessedAt,
  scOrderStatusLabel,
  scOrderStatusTone,
  scReasonLabel,
  scStockLabel,
  validateSCPurchase,
  type SCOrder,
  type SCShopItem,
} from '../sc'

const purchase = copy.pages.consoleScShop.purchase

function makeItem(overrides: Partial<SCShopItem> = {}): SCShopItem {
  return {
    id: 7,
    name: '抢先体验券',
    description: '兑换体验',
    price_sc: 100,
    stock: 5,
    enabled: true,
    sort_order: 1,
    image_url: '',
    ...overrides,
  }
}

function makeOrder(overrides: Partial<SCOrder> = {}): SCOrder {
  return {
    id: 12,
    user_id: 3,
    item_id: 7,
    item_name_snapshot: '抢先体验券',
    quantity: 2,
    unit_price_sc: 100,
    total_sc: 200,
    status: 'pending',
    note: '',
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
    fulfilled_by: 0,
    fulfilled_at: 0,
    ...overrides,
  }
}

describe('SC display helpers', () => {
  it('formats integer SC with grouping and a signed delta', () => {
    expect(formatSC(1000)).toBe('1,000 SC')
    expect(formatSC(0)).toBe('0 SC')
    expect(formatSC(Number.NaN)).toBe('—')
    expect(formatSCDelta(120)).toBe('+120 SC')
    expect(formatSCDelta(-40)).toBe('-40 SC')
    expect(formatSCDelta(Number.NaN)).toBe('—')
  })

  it('labels unlimited, sold-out and finite stock', () => {
    expect(scStockLabel(-1)).toBe(copy.pages.consoleScShop.shop.stock.unlimited)
    expect(scStockLabel(0)).toBe(copy.pages.consoleScShop.shop.stock.soldOut)
    expect(scStockLabel(3)).toBe(copy.pages.consoleScShop.shop.stock.remaining(3))
  })

  it('maps order statuses and ledger reasons to Chinese labels and tones', () => {
    expect(scOrderStatusLabel('pending')).toBe(copy.pages.consoleScShop.status.pending)
    expect(scOrderStatusLabel('fulfilled')).toBe(
      copy.pages.consoleScShop.status.fulfilled,
    )
    expect(scOrderStatusLabel('cancelled')).toBe(
      copy.pages.consoleScShop.status.cancelled,
    )
    expect(scOrderStatusTone('pending')).toBe('warning')
    expect(scOrderStatusTone('fulfilled')).toBe('success')
    expect(scOrderStatusTone('cancelled')).toBe('neutral')

    expect(scReasonLabel('review_reward')).toBe(
      copy.pages.consoleScShop.reasons.review_reward,
    )
    expect(scReasonLabel('admin_adjust')).toBe(
      copy.pages.consoleScShop.reasons.admin_adjust,
    )
    expect(scReasonLabel('shop_purchase')).toBe(
      copy.pages.consoleScShop.reasons.shop_purchase,
    )
    expect(scReasonLabel('shop_refund')).toBe(
      copy.pages.consoleScShop.reasons.shop_refund,
    )
    expect(scReasonLabel('mystery_reason')).toBe('mystery_reason')
  })

  it('shows a processed time only once the order leaves pending', () => {
    expect(scOrderProcessedAt(makeOrder({ status: 'pending', updated_at: 500 }))).toBe(0)
    expect(
      scOrderProcessedAt(
        makeOrder({ status: 'fulfilled', updated_at: 500, fulfilled_at: 600 }),
      ),
    ).toBe(600)
    expect(
      scOrderProcessedAt(makeOrder({ status: 'cancelled', updated_at: 700 })),
    ).toBe(700)
  })
})

describe('validateSCPurchase', () => {
  it('accepts a valid quantity and computes the exact total', () => {
    const result = validateSCPurchase(makeItem(), 500, ' 2 ')
    expect(result.errors).toEqual({})
    expect(result.total).toBe(200)
    expect(result.payload).toEqual({ item_id: 7, quantity: 2 })
  })

  it('rejects quantities outside 1..100 or non-integers', () => {
    for (const raw of ['', '0', '101', '1.5', 'abc', '-1']) {
      const result = validateSCPurchase(makeItem(), 500, raw)
      expect(result.payload).toBeNull()
      expect(result.total).toBeNull()
      expect(result.errors.quantity).toBe(purchase.errors.quantityInvalid)
    }
  })

  it('blocks finite stock shortfalls, sold-out and disabled items', () => {
    const short = validateSCPurchase(makeItem({ stock: 5 }), 5000, '6')
    expect(short.payload).toBeNull()
    expect(short.errors.stock).toBe(purchase.errors.stockInsufficient(5))

    const soldOut = validateSCPurchase(makeItem({ stock: 0 }), 5000, '1')
    expect(soldOut.payload).toBeNull()
    expect(soldOut.errors.item).toBe(purchase.errors.soldOut)

    const disabled = validateSCPurchase(makeItem({ enabled: false }), 5000, '1')
    expect(disabled.payload).toBeNull()
    expect(disabled.errors.item).toBe(purchase.errors.itemUnavailable)
  })

  it('treats -1 as unlimited stock and allows up to 100 units', () => {
    const result = validateSCPurchase(makeItem({ stock: -1, price_sc: 1 }), 100, '100')
    expect(result.errors).toEqual({})
    expect(result.total).toBe(100)
    expect(result.payload).toEqual({ item_id: 7, quantity: 100 })
  })

  it('blocks a total that exceeds the current balance', () => {
    const result = validateSCPurchase(makeItem(), 150, '2')
    expect(result.payload).toBeNull()
    expect(result.total).toBe(200)
    expect(result.errors.balance).toBe(
      purchase.errors.balanceInsufficient(formatSC(150), formatSC(200)),
    )
  })
})
