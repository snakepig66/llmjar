import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { invoiceErrorMessage } from '../errors'

const errors = copy.pages.consoleInvoices.errors

describe('invoiceErrorMessage', () => {
  it.each([
    ['Invoice request is not enabled', errors.notEnabled],
    ['This invoice kind is not available', errors.kindUnavailable],
    ['Invoice amount exceeds your invoiceable top-up amount', errors.insufficient],
    ['amount_cents must be a positive integer', errors.amountPositive],
    ['amount_cents must be at least 10000', errors.belowMin('¥100.00')],
    ['title is required', errors.titleRequired],
    ['title must not exceed 100 characters', errors.titleTooLong],
    ['tax_no must not exceed 100 characters', errors.taxNoTooLong],
    ['email must not exceed 255 characters', errors.emailTooLong],
    ['email must be a valid email address', errors.emailInvalid],
    [
      'An email address is required: the issued invoice is delivered there.',
      errors.emailRequired,
    ],
    ['note must not exceed 500 characters', errors.noteTooLong],
    ['Invoice request not found', errors.notFound],
    ['This invoice request can no longer be withdrawn.', errors.notPendingCancel],
    ['Only pending invoice requests can be changed', errors.notPending],
    ['Invalid invoice request payload', errors.invalidPayload],
    ['Invalid invoice request ID', errors.invalidId],
    ['Invalid invoice request status', errors.invalidStatus],
    ['Failed to load invoice summary', errors.loadSummary],
    ['Failed to load invoice requests', errors.loadRequests],
    ['Failed to submit invoice request', errors.failedCreate],
    ['Failed to cancel invoice request', errors.failedCancel],
    ['Failed to process invoice request', errors.failedCreate],
    ['User not found', errors.userNotFound],
  ])('maps "%s" to its Chinese message', (raw, expected) => {
    expect(invoiceErrorMessage(new ApiError(400, undefined, raw))).toBe(expected)
  })

  it('falls back by HTTP status when the message is unknown', () => {
    expect(invoiceErrorMessage(new ApiError(404, undefined, 'missing'))).toBe(errors.notFound)
    expect(invoiceErrorMessage(new ApiError(409, undefined, 'conflict'))).toBe(errors.conflict)
    expect(invoiceErrorMessage(new ApiError(403, undefined, 'forbidden'))).toBe(errors.generic)
    expect(invoiceErrorMessage(new Error('boom'))).toBe(errors.generic)
  })

  it('passes through an already localized error message', () => {
    expect(invoiceErrorMessage(new ApiError(400, undefined, '开票金额不足'))).toBe('开票金额不足')
  })
})
