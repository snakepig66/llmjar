import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adminErrorMessage } from './errors'

const errors = copy.pages.adminCommon.errors
const subscriptionErrors = copy.pages.adminSubscriptions.errors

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
    ).toBe(subscriptionErrors.complianceDisabled)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'Custom reset cycle must be greater than 0 seconds'),
      ),
    ).toBe(subscriptionErrors.resetCustomSecondsInvalid)
  })
})
