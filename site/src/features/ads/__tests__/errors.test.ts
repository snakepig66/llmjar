import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adErrorMessage, isInsufficientBalanceError } from '../errors'

const page = copy.pages.consoleAds
const errors = page.errors
const validation = page.validation

describe('adErrorMessage', () => {
  it('treats 402 and the insufficient_balance code as a top-up error', () => {
    const byCode = new ApiError(402, 'insufficient_balance', 'Insufficient balance')
    expect(isInsufficientBalanceError(byCode)).toBe(true)
    expect(adErrorMessage(byCode)).toBe(errors.insufficientBalance)

    const byStatus = new ApiError(402, undefined, 'payment required')
    expect(isInsufficientBalanceError(byStatus)).toBe(true)
    expect(adErrorMessage(byStatus)).toBe(errors.insufficientBalance)

    expect(isInsufficientBalanceError(new ApiError(409, undefined, 'Ad slot is occupied'))).toBe(
      false,
    )
  })

  it('keeps a Chinese server message untouched when it is not a top-up error', () => {
    const error = new ApiError(400, undefined, '余额不足，请充值后重试。')
    expect(adErrorMessage(error)).toBe('余额不足，请充值后重试。')
  })

  it('fills the day bounds into the localized range message', () => {
    const error = new ApiError(400, undefined, 'days must be between 1 and 10')
    expect(adErrorMessage(error)).toBe(validation.daysRange(1, 10))
  })

  it('maps slot conflicts and stale order states to buyer wording', () => {
    expect(
      adErrorMessage(new ApiError(409, undefined, 'Ad slot has a pending order')),
    ).toBe(errors.slotPending)
    expect(adErrorMessage(new ApiError(409, undefined, 'Ad slot is occupied'))).toBe(
      errors.slotOccupied,
    )
    expect(
      adErrorMessage(new ApiError(409, undefined, 'Ad slot is no longer available')),
    ).toBe(errors.slotUnavailable)
    expect(
      adErrorMessage(new ApiError(409, undefined, 'Only pending review ad orders can be edited')),
    ).toBe(errors.notPendingEdit)
    expect(
      adErrorMessage(
        new ApiError(409, undefined, 'Only pending review ad orders can be cancelled'),
      ),
    ).toBe(errors.notPendingCancel)
    expect(adErrorMessage(new ApiError(404, undefined, 'Ad order not found'))).toBe(
      errors.orderNotFound,
    )
  })

  it('maps material validation failures to the same field messages as the form', () => {
    expect(
      adErrorMessage(
        new ApiError(400, undefined, 'image_url must be an http(s) URL or a site-relative path'),
      ),
    ).toBe(validation.imageUrlInvalid)
    expect(adErrorMessage(new ApiError(400, undefined, 'target_url is required'))).toBe(
      validation.targetUrlRequired,
    )
    expect(
      adErrorMessage(new ApiError(400, undefined, 'text must not exceed 60 characters')),
    ).toBe(validation.textTooLong)
    expect(
      adErrorMessage(new ApiError(400, undefined, 'Ad slot is not rentable')),
    ).toBe(errors.notRentable)
    expect(
      adErrorMessage(new ApiError(400, undefined, 'Ad slot sales are not enabled')),
    ).toBe(errors.saleDisabled)
  })

  it('maps load, payload and fallback failures', () => {
    expect(adErrorMessage(new ApiError(500, undefined, 'Failed to load ad slots'))).toBe(
      errors.loadSlots,
    )
    expect(adErrorMessage(new ApiError(500, undefined, 'Failed to load ad orders'))).toBe(
      errors.loadOrders,
    )
    expect(adErrorMessage(new ApiError(400, undefined, 'Invalid ad order payload'))).toBe(
      errors.invalidPayload,
    )
    expect(
      adErrorMessage(new ApiError(500, undefined, 'Failed to refund ad order payment')),
    ).toBe(errors.refundFailed)
    expect(adErrorMessage(new ApiError(500, undefined, 'unexpected failure'))).toBe(
      errors.generic,
    )
  })
})
