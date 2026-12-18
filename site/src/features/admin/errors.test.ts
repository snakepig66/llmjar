import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adminErrorMessage } from './errors'

const errors = copy.pages.adminCommon.errors
const subscriptionErrors = copy.pages.adminSubscriptions.errors
const oauthErrors = copy.pages.adminOAuth.form.errors
const noticeErrors = copy.pages.adminNotices.errors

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
})
