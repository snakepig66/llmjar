import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { applicationErrorMessage } from '../errors'

const errors = copy.pages.consoleApplications.errors

describe('applicationErrorMessage', () => {
  it.each([
    [
      'You already have a pending application for this target',
      errors.pendingExists,
    ],
    ['Listing not found', errors.listingNotFound],
    ['Application not found', errors.applicationNotFound],
    ['Only pending applications can be approved', errors.notPending],
    ['Only pending applications can be rejected', errors.notPending],
    ['Only pending applications can be changed', errors.notPending],
    ['type must be one of certification, new_model, unban', errors.typeInvalid],
    ['listing_id is required', errors.listingRequired],
    ['listing_id must be omitted for new_model applications', errors.listingMustOmit],
    ['model must be empty for this application type', errors.modelMustEmpty],
    ['model is required for new_model applications', errors.modelRequired],
    ['model must not exceed 100 characters', errors.modelTooLong],
    ['model must not contain control characters', errors.modelInvalid],
    ['message is required', errors.messageRequired],
    ['message must not exceed 1000 characters', errors.messageTooLong],
    ['note must not exceed 500 characters', errors.noteTooLong],
    ['Invalid application payload', errors.invalidPayload],
    ['Invalid application ID', errors.invalidId],
    ['Invalid application type', errors.invalidType],
    ['Invalid application status', errors.invalidStatus],
    ['Failed to load applications', errors.loadApplications],
    ['Failed to load application', errors.loadApplications],
    ['Failed to submit application', errors.failedCreate],
    ['Failed to process application', errors.failedCreate],
    ['User not found', errors.userNotFound],
  ])('maps "%s" to its Chinese message', (raw, expected) => {
    expect(applicationErrorMessage(new ApiError(400, undefined, raw))).toBe(expected)
  })

  it('falls back by HTTP status when the message is unknown', () => {
    expect(applicationErrorMessage(new ApiError(404, undefined, 'missing'))).toBe(
      errors.applicationNotFound,
    )
    expect(applicationErrorMessage(new ApiError(409, undefined, 'conflict'))).toBe(
      errors.conflict,
    )
    expect(applicationErrorMessage(new ApiError(403, undefined, 'forbidden'))).toBe(
      errors.generic,
    )
    expect(applicationErrorMessage(new Error('boom'))).toBe(errors.generic)
  })

  it('passes through an already localized error message', () => {
    expect(applicationErrorMessage(new ApiError(400, undefined, '申请说明过长'))).toBe(
      '申请说明过长',
    )
  })
})
