import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adminErrorMessage } from './errors'

const errors = copy.pages.adminCommon.errors
const subscriptionErrors = copy.pages.adminSubscriptions.errors
const oauthErrors = copy.pages.adminOAuth.form.errors
const noticeErrors = copy.pages.adminNotices.errors
const orderErrors = copy.pages.adminOrders.errors
const redemptionErrors = copy.pages.adminRedemptions.errors
const auditErrors = copy.pages.adminAudit.errors
const ledgerErrors = copy.pages.adminSiteLedger.errors
const sidebarAdsErrors = copy.pages.adminSidebarAds.errors

describe('adminErrorMessage', () => {
  it('explains a model that is still referenced by a channel model', () => {
    const error = new ApiError(409, undefined, 'model is referenced by a channel model')
    expect(adminErrorMessage(error)).toBe(errors.modelInUse)
  })

  it('keeps the generic wording for other conflicts', () => {
    const error = new ApiError(409, undefined, 'version mismatch')
    expect(adminErrorMessage(error)).toBe(errors.conflict)
  })

  it('maps a rejected capability list to the invalid-body wording', () => {
    const error = new ApiError(
      400,
      undefined,
      'capabilities must be a JSON array of supported tags: text, reasoning, vision',
    )
    expect(adminErrorMessage(error)).toBe(errors.invalidBody)
  })

  it('translates subscription plan validation and compliance failures', () => {
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Subscription plan title cannot be empty'),
      ),
    ).toBe(subscriptionErrors.titleRequired)
    expect(adminErrorMessage(new ApiError(400, undefined, 'Price cannot exceed 9999'))).toBe(
      subscriptionErrors.priceInvalid,
    )
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Upgrade group does not exist')),
    ).toBe(subscriptionErrors.upgradeGroupInvalid)
    expect(
      adminErrorMessage(
        new ApiError(
          403,
          undefined,
          'Payment, redemption, subscription, and invitation reward features are disabled.',
        ),
      ),
    ).toBe(errors.complianceDisabled)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Custom reset cycle must be greater than 0 seconds'),
      ),
    ).toBe(subscriptionErrors.resetCustomSecondsInvalid)
  })

  it('translates custom OAuth provider slug, binding and discovery failures', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'This slug is already in use')),
    ).toBe(oauthErrors.slugTaken)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'This slug conflicts with a built-in OAuth provider'),
      ),
    ).toBe(oauthErrors.slugConflict)
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'This OAuth provider still has linked users and cannot be deleted. Unbind all users first.',
        ),
      ),
    ).toBe(oauthErrors.hasBindings)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Enter the Discovery URL or Issuer URL first'),
      ),
    ).toBe(oauthErrors.discoveryRequired)
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'Invalid Discovery URL. Only http and https are supported',
        ),
      ),
    ).toBe(oauthErrors.discoveryInvalidUrl)
    expect(
      adminErrorMessage(
        new ApiError(500, undefined, 'Failed to fetch the Discovery configuration: timeout'),
      ),
    ).toBe(oauthErrors.discoveryFetch)
    expect(
      adminErrorMessage(
        new ApiError(502, undefined, 'Failed to parse the Discovery configuration: bad json'),
      ),
    ).toBe(oauthErrors.discoveryParse)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'access_policy must be valid JSON'),
      ),
    ).toBe(oauthErrors.accessPolicyInvalid)
  })

  it('translates system notice validation and lookup failures', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Notice content is required')),
    ).toBe(noticeErrors.contentRequired)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Notice content must not exceed 5000 characters'),
      ),
    ).toBe(noticeErrors.contentTooLong)
    expect(adminErrorMessage(new ApiError(404, undefined, 'Notice not found'))).toBe(
      noticeErrors.notFound,
    )
    expect(adminErrorMessage(new ApiError(400, undefined, 'Invalid notice ID'))).toBe(
      errors.invalidBody,
    )
  })

  it('translates sidebar ads validation and save failures', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid sidebar ads payload')),
    ).toBe(sidebarAdsErrors.payload)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Sidebar ads support at most 3 image slots'),
      ),
    ).toBe(sidebarAdsErrors.tooManySlots)
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'Sidebar ads image slot #1 has an invalid or unsafe image URL',
        ),
      ),
    ).toBe(sidebarAdsErrors.imageUrlInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Sidebar ads image slot #1 has an invalid or unsafe URL'),
      ),
    ).toBe(sidebarAdsErrors.imageLinkInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Sidebar ads image slot #1 has a URL but no image'),
      ),
    ).toBe(sidebarAdsErrors.imageUrlWithoutImage)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Sidebar ads text slot #1 cannot exceed 60 characters'),
      ),
    ).toBe(sidebarAdsErrors.textTooLong)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Sidebar ads text slot #1 has an invalid or unsafe URL'),
      ),
    ).toBe(sidebarAdsErrors.textLinkInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Sidebar ads text slot #1 has a URL but no text'),
      ),
    ).toBe(sidebarAdsErrors.textWithoutText)
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'Sidebar ads manual_expires contains an invalid slot: image_4',
        ),
      ),
    ).toBe(sidebarAdsErrors.expiryInvalidSlot)
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'Sidebar ads manual_expires for slot image_1 must be a future Unix timestamp',
        ),
      ),
    ).toBe(sidebarAdsErrors.expiryPast)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Sidebar ads rentable contains an invalid slot: image_4'),
      ),
    ).toBe(sidebarAdsErrors.rentableInvalid)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to save sidebar ads')),
    ).toBe(sidebarAdsErrors.saveFailed)
  })

  it('translates top-up order completion failures into order wording', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Order number not provided')),
    ).toBe(orderErrors.numberRequired)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Top-up order does not exist')),
    ).toBe(orderErrors.notFound)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Order is not pending payment and cannot be completed'),
      ),
    ).toBe(orderErrors.notPending)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid top-up quota')),
    ).toBe(orderErrors.quotaInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Wallet quota limit exceeded')),
    ).toBe(orderErrors.quotaExceeded)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Failed to search top-up records')),
    ).toBe(orderErrors.searchFailed)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid parameters')),
    ).toBe(errors.invalidBody)
  })

  it('translates site ledger category and entry failures', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Category name is required')),
    ).toBe(ledgerErrors.nameRequired)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Category name must not exceed 100 characters'),
      ),
    ).toBe(ledgerErrors.nameTooLong)
    expect(
      adminErrorMessage(new ApiError(409, undefined, 'Category name already exists')),
    ).toBe(ledgerErrors.nameTaken)
    expect(
      adminErrorMessage(
        new ApiError(409, undefined, 'Category is in use by ledger entries'),
      ),
    ).toBe(ledgerErrors.categoryInUse)
    expect(adminErrorMessage(new ApiError(404, undefined, 'Category not found'))).toBe(
      ledgerErrors.categoryNotFound,
    )
    expect(adminErrorMessage(new ApiError(400, undefined, 'Invalid category ID'))).toBe(
      ledgerErrors.invalidCategory,
    )
    expect(adminErrorMessage(new ApiError(400, undefined, 'Invalid entry ID'))).toBe(
      ledgerErrors.invalidEntry,
    )
    expect(adminErrorMessage(new ApiError(400, undefined, 'Amount must not be zero'))).toBe(
      ledgerErrors.amountZero,
    )
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'Amount must be between -1000000000000 and 1000000000000 cents',
        ),
      ),
    ).toBe(ledgerErrors.amountRange)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'occurred_at must be a positive Unix timestamp in seconds'),
      ),
    ).toBe(ledgerErrors.occurredAtInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Note must not exceed 500 characters'),
      ),
    ).toBe(ledgerErrors.noteTooLong)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid time range')),
    ).toBe(ledgerErrors.timeRangeInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid from timestamp')),
    ).toBe(ledgerErrors.timeRangeInvalid)
    expect(adminErrorMessage(new ApiError(404, undefined, 'Entry not found'))).toBe(
      ledgerErrors.entryNotFound,
    )
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to load entries')),
    ).toBe(ledgerErrors.loadFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to save entry')),
    ).toBe(ledgerErrors.saveFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to delete category')),
    ).toBe(ledgerErrors.deleteFailed)
  })

  it('translates redemption code validation, generation and batch failures', () => {
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Redemption code name length must be between 1-20'),
      ),
    ).toBe(redemptionErrors.nameLength)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Maximum 100 redemption codes can be generated at once'),
      ),
    ).toBe(redemptionErrors.countInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Redemption quota must be positive')),
    ).toBe(redemptionErrors.quotaInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'wallet quota exceeds 9007199254740991')),
    ).toBe(redemptionErrors.quotaExceeded)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Expiration time cannot be earlier than current time'),
      ),
    ).toBe(redemptionErrors.expiredInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Used redemption code cannot be modified or re-enabled'),
      ),
    ).toBe(redemptionErrors.usedImmutable)
    expect(
      adminErrorMessage(
        new ApiError(200, undefined, 'Failed to create redemption code, please try again later'),
      ),
    ).toBe(redemptionErrors.createFailed)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'select between 1 and 1000 redemption codes')),
    ).toBe(redemptionErrors.batchInvalid)
  })

  it('translates audit log filter and pagination failures', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid audit pagination')),
    ).toBe(auditErrors.paginationInvalid)
    expect(adminErrorMessage(new ApiError(400, undefined, 'Invalid audit filters'))).toBe(
      auditErrors.filtersInvalid,
    )
    expect(adminErrorMessage(new ApiError(400, undefined, 'Invalid audit time range'))).toBe(
      auditErrors.timeRangeInvalid,
    )
    expect(adminErrorMessage(new ApiError(400, undefined, 'Invalid audit result'))).toBe(
      auditErrors.resultInvalid,
    )
  })

  it('translates ad slot config, review and order failures', () => {
    const adSlotErrors = copy.pages.adminAdSlots.errors
    const adSlotConfig = copy.pages.adminAdSlots.config.validation

    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to load ad slot status')),
    ).toBe(adSlotErrors.loadStatus)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to load ad orders')),
    ).toBe(adSlotErrors.loadOrders)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Only pending review ad orders can be approved'),
      ),
    ).toBe(adSlotErrors.notPendingApprove)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Only pending review ad orders can be rejected'),
      ),
    ).toBe(adSlotErrors.notPendingReject)
    expect(adminErrorMessage(new ApiError(404, undefined, 'Ad order not found'))).toBe(
      adSlotErrors.orderNotFound,
    )
    expect(adminErrorMessage(new ApiError(409, undefined, 'Ad slot is occupied'))).toBe(
      adSlotErrors.slotOccupied,
    )
    expect(
      adminErrorMessage(new ApiError(409, undefined, 'Ad slot has a pending order')),
    ).toBe(adSlotErrors.slotPending)
    expect(
      adminErrorMessage(new ApiError(409, undefined, 'Ad slot is no longer available')),
    ).toBe(adSlotErrors.slotUnavailable)
    expect(
      adminErrorMessage(
        new ApiError(402, undefined, 'Insufficient balance'),
      ),
    ).toBe(adSlotErrors.insufficientBalance)
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'image_price_micro_per_day must be positive when ad slot sales are enabled',
        ),
      ),
    ).toBe(adSlotErrors.imagePricePositive)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'min_days must be at least 1')),
    ).toBe(adSlotConfig.minDaysInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'max_days must be greater than or equal to min_days'),
      ),
    ).toBe(adSlotConfig.maxDaysTooSmall)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Reject reason must not exceed 500 characters'),
      ),
    ).toBe(adSlotErrors.rejectReasonTooLong)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to save ad slot sale config')),
    ).toBe(adSlotErrors.saveFailed)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'days must be between 1 and 365')),
    ).toBe(adSlotErrors.daysRange)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Invalid ad slot sale config payload'),
      ),
    ).toBe(adSlotErrors.invalidPayload)
  })

  it('translates channel review removal config validation and save failures', () => {
    const removalErrors = copy.pages.adminReviews.removalConfig.errors

    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid channel review config payload')),
    ).toBe(removalErrors.invalidPayload)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'sc_remove_bad_cost must not be negative'),
      ),
    ).toBe(removalErrors.costInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'sc_remove_bad_cost must not exceed 1000000000000'),
      ),
    ).toBe(removalErrors.costInvalid)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'bad_rating_threshold must not be negative'),
      ),
    ).toBe(removalErrors.thresholdInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'bad_rating_threshold must not exceed 5')),
    ).toBe(removalErrors.thresholdInvalid)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to save channel review config')),
    ).toBe(removalErrors.saveFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'failed to load channel review config')),
    ).toBe(removalErrors.loadFailed)
  })
})
