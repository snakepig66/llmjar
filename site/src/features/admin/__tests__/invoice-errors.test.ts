import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adminErrorMessage } from '../errors'

const invoiceErrors = copy.pages.adminInvoices.errors
const ledgerErrors = copy.pages.adminSiteLedger.errors

describe('adminErrorMessage: invoices', () => {
  it('maps config validation and save failures', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid invoice config payload')),
    ).toBe(invoiceErrors.invalidConfigPayload)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'min_amount_cents must not be negative')),
    ).toBe(invoiceErrors.minNegative)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'min_amount_cents must not exceed 1000000000000'),
      ),
    ).toBe(invoiceErrors.minTooHigh)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'kind code at index 2 is required')),
    ).toBe(invoiceErrors.codeRequired)
    expect(
      adminErrorMessage(
        new ApiError(
          400,
          undefined,
          'kind code at index 2 must be 1 to 32 characters of a-z, 0-9, _ or -',
        ),
      ),
    ).toBe(invoiceErrors.codeInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'kind name at index 2 is required')),
    ).toBe(invoiceErrors.nameRequired)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'kind name at index 2 must not exceed 50 characters'),
      ),
    ).toBe(invoiceErrors.nameTooLong)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'tax_rate_bps at index 2 must be between 0 and 5000'),
      ),
    ).toBe(invoiceErrors.taxRateInvalid)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'kinds must not exceed 20 entries')),
    ).toBe(invoiceErrors.tooManyKinds)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to save invoice config')),
    ).toBe(invoiceErrors.saveConfigFailed)
  })

  it('maps review, issue and reject failures', () => {
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to load invoice requests')),
    ).toBe(invoiceErrors.loadRequests)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid invoice issue payload')),
    ).toBe(invoiceErrors.invalidBody)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid invoice rejection payload')),
    ).toBe(invoiceErrors.invalidBody)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'invoice_no is required')),
    ).toBe(invoiceErrors.invoiceNoRequired)
    expect(
      adminErrorMessage(
        new ApiError(400, undefined, 'invoice_no must not exceed 100 characters'),
      ),
    ).toBe(invoiceErrors.invoiceNoTooLong)
    expect(
      adminErrorMessage(
        new ApiError(409, undefined, 'Only pending invoice requests can be issued'),
      ),
    ).toBe(invoiceErrors.notPendingIssue)
    expect(
      adminErrorMessage(
        new ApiError(409, undefined, 'Only pending invoice requests can be rejected'),
      ),
    ).toBe(invoiceErrors.notPendingReject)
    expect(
      adminErrorMessage(
        new ApiError(409, undefined, 'Only pending invoice requests can be changed'),
      ),
    ).toBe(invoiceErrors.notPending)
    expect(
      adminErrorMessage(new ApiError(409, undefined, 'Invoice number already exists')),
    ).toBe(invoiceErrors.invoiceNoExists)
    expect(
      adminErrorMessage(new ApiError(404, undefined, 'Invoice request not found')),
    ).toBe(invoiceErrors.notFound)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid invoice request status')),
    ).toBe(invoiceErrors.invalidStatus)
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'Invalid invoice request ID')),
    ).toBe(invoiceErrors.invalidId)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to issue invoice request')),
    ).toBe(invoiceErrors.actionFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to reject invoice request')),
    ).toBe(invoiceErrors.actionFailed)
    expect(
      adminErrorMessage(new ApiError(500, undefined, 'Failed to process invoice request')),
    ).toBe(invoiceErrors.actionFailed)
  })

  it('shares the generic note-length wording with other admin records', () => {
    expect(
      adminErrorMessage(new ApiError(400, undefined, 'note must not exceed 500 characters')),
    ).toBe(ledgerErrors.noteTooLong)
  })
})
