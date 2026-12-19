import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adminErrorMessage } from '../errors'

const errors = copy.pages.adminApplications.errors

describe('adminErrorMessage for seller applications', () => {
  it.each([
    ['Only pending applications can be approved', errors.notPendingApprove],
    ['Only pending applications can be rejected', errors.notPendingReject],
    ['Only pending applications can be changed', errors.notPending],
    ['Application not found', errors.notFound],
    ['Invalid application approval payload', errors.invalidPayload],
    ['Invalid application rejection payload', errors.invalidPayload],
    ['Invalid application ID', errors.invalidId],
    ['Invalid application type', errors.invalidType],
    ['Invalid application status', errors.invalidStatus],
    ['Failed to load applications', errors.loadApplications],
    ['Failed to approve application', errors.actionFailed],
    ['Failed to reject application', errors.actionFailed],
    ['Failed to process application', errors.actionFailed],
  ])('maps "%s" to its Chinese message', (raw, expected) => {
    expect(adminErrorMessage(new ApiError(400, undefined, raw))).toBe(expected)
  })

  it('keeps earlier module mappings intact for the shared pending and load messages', () => {
    expect(
      adminErrorMessage(
        new ApiError(409, undefined, 'Only pending invoice requests can be issued'),
      ),
    ).toBe(copy.pages.adminInvoices.errors.notPendingIssue)
    expect(
      adminErrorMessage(
        new ApiError(404, undefined, 'Direct IP application not found'),
      ),
    ).toBe(copy.pages.adminDirectIp.errors.notFound)
  })

  it('falls back to the generic message for an unknown error', () => {
    expect(adminErrorMessage(new ApiError(500, undefined, 'boom'))).toBe(
      copy.pages.adminCommon.errors.generic,
    )
  })
})
