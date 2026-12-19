import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adminErrorMessage } from '../errors'

const scErrors = copy.pages.adminScShop.errors
const configValidation = copy.pages.adminScShop.reviewConfig.validation
const ledgerErrors = copy.pages.adminSiteLedger.errors

describe('adminErrorMessage: SC shop and credits', () => {
  it('maps item load, validation, save and delete failures', () => {
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to load SC shop items')),
    ).toBe(scErrors.loadItems)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid SC shop item payload')),
    ).toBe(scErrors.invalidItemPayload)
    expect(adminErrorMessage(new ApiError(400, undefined, 'name is required'))).toBe(
      scErrors.nameRequired,
    )
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'name must not exceed 100 characters'),
      ),
    ).toBe(scErrors.nameTooLong)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'description must not exceed 500 characters'),
      ),
    ).toBe(scErrors.descriptionTooLong)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'price_sc must be between 1 and 1000000000000'),
      ),
    ).toBe(scErrors.priceRange)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'stock must be between -1 and 1000000000'),
      ),
    ).toBe(scErrors.stockRange)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'sort_order must be between 0 and 1000000'),
      ),
    ).toBe(scErrors.sortOrderRange)
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'image_url must be an http(s) URL or a site-relative path',
        ),
      ),
    ).toBe(scErrors.imageUrlInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'image_url must not exceed 500 characters'),
      ),
    ).toBe(scErrors.imageUrlTooLong)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid SC shop item ID')),
    ).toBe(scErrors.invalidItemId)
    expect(
      adminErrorMessage(new ApiError(404, undefined, 'SC shop item not found')),
    ).toBe(scErrors.itemNotFound)
    expect(
      adminErrorMessage(
        new ApiError(
          409,
          undefined,
          'SC shop item has pending orders and cannot be deleted',
        ),
      ),
    ).toBe(scErrors.itemHasPendingOrders)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to save SC shop item')),
    ).toBe(scErrors.saveItemFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to delete SC shop item')),
    ).toBe(scErrors.deleteItemFailed)
  })

  it('maps order load, filter and transition failures', () => {
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to load SC shop orders')),
    ).toBe(scErrors.loadOrders)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid SC order status')),
    ).toBe(scErrors.invalidOrderStatus)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid SC shop order payload')),
    ).toBe(scErrors.invalidOrderPayload)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid SC shop order ID')),
    ).toBe(scErrors.invalidOrderId)
    expect(
      adminErrorMessage(new ApiError(404, undefined, 'SC shop order not found')),
    ).toBe(scErrors.orderNotFound)
    expect(
      adminErrorMessage(
        new ApiError(409, undefined, 'Only pending SC orders can be fulfilled'),
      ),
    ).toBe(scErrors.notPendingFulfill)
    expect(
      adminErrorMessage(
        new ApiError(409, undefined, 'Only pending SC orders can be cancelled'),
      ),
    ).toBe(scErrors.notPendingCancel)
    expect(
      adminErrorMessage(
        new ApiError(409, undefined, 'SC shop order has already been refunded'),
      ),
    ).toBe(scErrors.refundAlreadyApplied)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to fulfill SC shop order')),
    ).toBe(scErrors.fulfillFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to cancel SC shop order')),
    ).toBe(scErrors.cancelFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to process SC request')),
    ).toBe(scErrors.actionFailed)
  })

  it('maps SC adjustment failures', () => {
    expect(adminErrorMessage(new ApiError(404, undefined, 'User not found'))).toBe(
      scErrors.userNotFound,
    )
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid SC adjustment payload')),
    ).toBe(scErrors.invalidAdjustPayload)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'user_id must be a positive integer')),
    ).toBe(scErrors.userIdInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'delta must not be zero')),
    ).toBe(scErrors.deltaZero)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'delta is out of range')),
    ).toBe(scErrors.deltaRange)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'reason must not exceed 500 characters'),
      ),
    ).toBe(scErrors.reasonTooLong)
    expect(
      adminErrorMessage(new ApiError(409, undefined, 'Insufficient SC balance')),
    ).toBe(scErrors.insufficientBalance)
    expect(
      adminErrorMessage(new ApiError(409, undefined, 'SC balance limit exceeded')),
    ).toBe(scErrors.balanceLimit)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to adjust SC balance')),
    ).toBe(scErrors.adjustFailed)
  })

  it('maps review reward configuration failures', () => {
    expect(
      adminErrorMessage(
        new ApiError(500, undefined, 'Failed to load review reward config'),
      ),
    ).toBe(scErrors.loadReviewConfig)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Invalid review reward config payload'),
      ),
    ).toBe(scErrors.invalidReviewConfig)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'daily_reviews_per_channel must not be negative'),
      ),
    ).toBe(configValidation.dailyInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'daily_reviews_per_channel must not exceed 1000000'),
      ),
    ).toBe(configValidation.dailyInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'sc_review_reward must not be negative')),
    ).toBe(configValidation.rewardInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'sc_review_reward must not exceed 1000000'),
      ),
    ).toBe(configValidation.rewardInvalid)
    expect(
      adminErrorMessage(
        new ApiError(500, undefined, 'Failed to save review reward config'),
      ),
    ).toBe(scErrors.saveReviewConfigFailed)
  })

  it('keeps existing site-ledger name and note mappings intact', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Category name is required')),
    ).toBe(ledgerErrors.nameRequired)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Category name must not exceed 100 characters'),
      ),
    ).toBe(ledgerErrors.nameTooLong)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Note must not exceed 500 characters'),
      ),
    ).toBe(ledgerErrors.noteTooLong)
  })
})
