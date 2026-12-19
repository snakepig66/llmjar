import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import {
  isInsufficientSCError,
  isInsufficientStockError,
  scErrorMessage,
} from '../errors'

const errors = copy.pages.consoleScShop.errors
const purchase = copy.pages.consoleScShop.purchase

describe('SC error classification', () => {
  it('detects insufficient SC by code, status or message', () => {
    expect(
      isInsufficientSCError(new ApiError(402, 'insufficient_sc', 'payment required')),
    ).toBe(true)
    expect(isInsufficientSCError(new ApiError(402, undefined, 'payment required'))).toBe(
      true,
    )
    expect(
      isInsufficientSCError(
        new ApiError(400, undefined, 'Insufficient sharer credits for this purchase.'),
      ),
    ).toBe(true)
    expect(
      isInsufficientSCError(new ApiError(409, 'insufficient_stock', 'stock short')),
    ).toBe(false)
  })

  it('detects insufficient stock by code or message', () => {
    expect(
      isInsufficientStockError(new ApiError(409, 'insufficient_stock', 'Insufficient SC shop stock')),
    ).toBe(true)
    expect(
      isInsufficientStockError(new ApiError(409, undefined, 'Insufficient SC shop stock')),
    ).toBe(true)
    expect(isInsufficientStockError(new ApiError(402, 'insufficient_sc', 'payment required'))).toBe(
      false,
    )
  })
})

describe('scErrorMessage', () => {
  it('keeps a Chinese server message untouched', () => {
    expect(scErrorMessage(new ApiError(400, undefined, '余额不足，请稍后重试。'))).toBe(
      '余额不足，请稍后重试。',
    )
  })

  it('maps purchase failures to buyer wording', () => {
    expect(
      scErrorMessage(new ApiError(402, 'insufficient_sc', 'Insufficient sharer credits for this purchase.')),
    ).toBe(errors.insufficientSc)
    expect(
      scErrorMessage(new ApiError(409, 'insufficient_stock', 'Insufficient SC shop stock')),
    ).toBe(errors.insufficientStock)
    expect(
      scErrorMessage(new ApiError(400, undefined, 'SC shop item is not available')),
    ).toBe(errors.itemUnavailable)
    expect(
      scErrorMessage(new ApiError(404, undefined, 'SC shop item not found')),
    ).toBe(errors.itemNotFound)
    expect(
      scErrorMessage(new ApiError(400, undefined, 'quantity must be between 1 and 100')),
    ).toBe(purchase.errors.quantityInvalid)
    expect(
      scErrorMessage(new ApiError(400, undefined, 'Invalid SC shop purchase payload')),
    ).toBe(errors.invalidPayload)
    expect(
      scErrorMessage(new ApiError(400, undefined, 'Failed to process SC shop purchase')),
    ).toBe(errors.purchaseFailed)
  })

  it('maps account, shop, order and ledger load failures', () => {
    expect(
      scErrorMessage(new ApiError(500, undefined, 'Failed to load SC account')),
    ).toBe(errors.loadAccount)
    expect(
      scErrorMessage(new ApiError(500, undefined, 'Failed to load SC ledger')),
    ).toBe(errors.loadLedger)
    expect(
      scErrorMessage(new ApiError(500, undefined, 'Failed to load SC shop')),
    ).toBe(errors.loadShop)
    expect(
      scErrorMessage(new ApiError(500, undefined, 'Failed to load SC shop orders')),
    ).toBe(errors.loadOrders)
    expect(
      scErrorMessage(new ApiError(400, undefined, 'Invalid SC order status')),
    ).toBe(errors.invalidStatus)
  })

  it('falls back on status and generic wording', () => {
    expect(scErrorMessage(new ApiError(404, undefined, 'something disappeared'))).toBe(
      errors.itemNotFound,
    )
    expect(scErrorMessage(new ApiError(500, undefined, 'something unexpected'))).toBe(
      errors.generic,
    )
    expect(scErrorMessage(new Error('boom'))).toBe(errors.generic)
  })
})
