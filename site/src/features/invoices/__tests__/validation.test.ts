import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import type { InvoiceConfig, InvoiceSummary } from '../types'
import {
  invoiceApplyBlock,
  isValidInvoiceEmail,
  validateInvoiceIssueForm,
  validateInvoiceRejectForm,
  validateInvoiceRequestForm,
  type InvoiceRequestFormState,
} from '../validation'

const validation = copy.pages.consoleInvoices.validation
const issueDialog = copy.pages.adminInvoices.review.issueDialog
const rejectDialog = copy.pages.adminInvoices.review.rejectDialog

function makeConfig(overrides: Partial<InvoiceConfig> = {}): InvoiceConfig {
  return {
    enabled: true,
    min_amount_cents: 10000n,
    email_required: false,
    kinds: [
      { code: 'vat_normal', name: '增值税普通发票', tax_rate_bps: 600 },
      { code: 'vat_special', name: '增值税专用发票', tax_rate_bps: 1300 },
    ],
    ...overrides,
  }
}

function makeForm(overrides: Partial<InvoiceRequestFormState> = {}): InvoiceRequestFormState {
  return {
    kind: 'vat_normal',
    amountYuan: '100',
    title: '杭州某某科技有限公司',
    taxNo: '91330100MA2XXXXXXX',
    email: 'bill@example.com',
    note: '请尽快开票',
    ...overrides,
  }
}

describe('isValidInvoiceEmail', () => {
  it('accepts addresses matching the backend email rules', () => {
    expect(isValidInvoiceEmail('bill@example.com')).toBe(true)
    expect(isValidInvoiceEmail('  bill@example.com  ')).toBe(true)
    expect(isValidInvoiceEmail('a.b+tag@sub.example.co')).toBe(true)
    expect(isValidInvoiceEmail('User@Example.COM')).toBe(true)
    expect(isValidInvoiceEmail('user@ex-ample.com')).toBe(true)
  })

  it('rejects malformed addresses, whitespace, control characters and invalid domains', () => {
    for (const raw of [
      '',
      'bill@',
      '@example.com',
      'a@b@c.com',
      'a..b@example.com',
      '.a@example.com',
      'a.@example.com',
      'a b@example.com',
      'a\tb@example.com',
      'a@example',
      'a@localhost',
      'a@-example.com',
      'a@example-.com',
      'a@example.c',
      'a@example.123',
      'a@example_com',
      'a@[127.0.0.1]',
      `${'a'.repeat(65)}@example.com`,
      `${'a'.repeat(64)}@${'b'.repeat(180)}.com`,
    ]) {
      expect(isValidInvoiceEmail(raw)).toBe(false)
    }
  })
})

describe('validateInvoiceRequestForm', () => {
  it('builds a trimmed payload with exact cents and falls back to the first kind', () => {
    const result = validateInvoiceRequestForm(
      makeForm({ kind: 'removed_kind', title: '  抬头  ', taxNo: ' TAX-1 ', note: ' 备注 ' }),
      makeConfig(),
      40000n,
    )
    expect(result.payload).toEqual({
      kind: 'vat_normal',
      amount_cents: 10000,
      title: '抬头',
      tax_no: 'TAX-1',
      email: 'bill@example.com',
      note: '备注',
    })
    expect(result.errors).toEqual({})
  })

  it('maps amount format, positivity, minimum and available-limit errors', () => {
    const config = makeConfig()
    const cases: Array<[string, string]> = [
      ['', validation.amountFormat],
      ['abc', validation.amountFormat],
      ['12.345', validation.amountFormat],
      ['0', validation.amountPositive],
      ['-1', validation.amountPositive],
      ['90071992547410', validation.amountTooLarge],
      ['0.01', validation.amountBelowMin('¥100.00')],
      ['99.99', validation.amountBelowMin('¥100.00')],
      ['400.01', validation.amountExceedsAvailable('¥400.00')],
    ]
    for (const [amountYuan, expected] of cases) {
      const result = validateInvoiceRequestForm(
        makeForm({ amountYuan }),
        config,
        40000n,
      )
      expect(result.payload).toBeNull()
      expect(result.errors.amountYuan).toBe(expected)
    }
  })

  it('accepts the minimum and the full available amount as boundaries', () => {
    expect(
      validateInvoiceRequestForm(makeForm({ amountYuan: '100' }), makeConfig(), 10000n).payload,
    ).not.toBeNull()
    expect(
      validateInvoiceRequestForm(makeForm({ amountYuan: '400' }), makeConfig(), 40000n).payload,
    ).not.toBeNull()
  })

  it('validates title, tax number, email and note lengths', () => {
    const config = makeConfig()
    expect(
      validateInvoiceRequestForm(makeForm({ title: '   ' }), config, 40000n).errors.title,
    ).toBe(validation.titleRequired)
    expect(
      validateInvoiceRequestForm(makeForm({ title: '抬'.repeat(101) }), config, 40000n).errors
        .title,
    ).toBe(validation.titleTooLong)
    expect(
      validateInvoiceRequestForm(makeForm({ title: '抬'.repeat(100) }), config, 40000n).errors
        .title,
    ).toBeUndefined()
    expect(
      validateInvoiceRequestForm(makeForm({ taxNo: '9'.repeat(101) }), config, 40000n).errors
        .taxNo,
    ).toBe(validation.taxNoTooLong)
    expect(
      validateInvoiceRequestForm(makeForm({ email: 'bad@' }), config, 40000n).errors.email,
    ).toBe(validation.emailInvalid)
    expect(
      validateInvoiceRequestForm(
        makeForm({ email: `${'a'.repeat(64)}@${'b'.repeat(190)}.com` }),
        config,
        40000n,
      ).errors.email,
    ).toBe(validation.emailTooLong)
    expect(
      validateInvoiceRequestForm(makeForm({ note: '备'.repeat(501) }), config, 40000n).errors
        .note,
    ).toBe(validation.noteTooLong)
    expect(
      validateInvoiceRequestForm(makeForm({ note: '备'.repeat(500) }), config, 40000n).errors.note,
    ).toBeUndefined()
  })

  it('requires an email only when the configuration requires it and rejects invalid optional email', () => {
    const required = makeConfig({ email_required: true })
    expect(
      validateInvoiceRequestForm(makeForm({ email: '  ' }), required, 40000n).errors.email,
    ).toBe(validation.emailRequired)
    expect(
      validateInvoiceRequestForm(makeForm({ email: 'bill@example.com' }), required, 40000n)
        .errors.email,
    ).toBeUndefined()
    expect(
      validateInvoiceRequestForm(makeForm({ email: '  ' }), makeConfig(), 40000n).errors.email,
    ).toBeUndefined()
  })

  it('reports an unavailable kind when no kinds are configured', () => {
    const result = validateInvoiceRequestForm(makeForm(), makeConfig({ kinds: [] }), 40000n)
    expect(result.payload).toBeNull()
    expect(result.errors.kind).toBe(validation.kindUnavailable)
  })
})

describe('issue and reject validation', () => {
  it('validates the issue invoice number and note, trimming both', () => {
    expect(validateInvoiceIssueForm('   ', '').errors.invoiceNo).toBe(
      issueDialog.invoiceNoRequired,
    )
    expect(validateInvoiceIssueForm('F'.repeat(101), '').errors.invoiceNo).toBe(
      issueDialog.invoiceNoTooLong,
    )
    expect(validateInvoiceIssueForm('FP-1', '备'.repeat(501)).errors.note).toBe(
      issueDialog.noteTooLong,
    )
    expect(validateInvoiceIssueForm('  FP-1  ', '  已交付  ').payload).toEqual({
      invoice_no: 'FP-1',
      note: '已交付',
    })
    expect(validateInvoiceIssueForm('FP-1', '').payload).toEqual({
      invoice_no: 'FP-1',
      note: '',
    })
  })

  it('allows an empty rejection reason and rejects one over 500 characters', () => {
    expect(validateInvoiceRejectForm('').payload).toEqual({ note: '' })
    expect(validateInvoiceRejectForm('  信息不全  ').payload).toEqual({ note: '信息不全' })
    expect(validateInvoiceRejectForm('因'.repeat(501))).toEqual({
      payload: null,
      error: rejectDialog.noteTooLong,
    })
  })
})

describe('invoiceApplyBlock', () => {
  function summary(overrides: Partial<InvoiceSummary> = {}): InvoiceSummary {
    return {
      config: makeConfig(),
      total_topup_cents: 50000n,
      used_cents: 10000n,
      available_cents: 40000n,
      ...overrides,
    }
  }

  it('allows applying when enabled with kinds and enough available amount', () => {
    expect(invoiceApplyBlock(summary())).toBeNull()
    expect(invoiceApplyBlock(summary({ config: makeConfig({ min_amount_cents: 0n }) }))).toBeNull()
  })

  it('reports the blocking reason in priority order', () => {
    expect(
      invoiceApplyBlock(summary({ config: makeConfig({ enabled: false }) })),
    ).toBe('disabled')
    expect(
      invoiceApplyBlock(summary({ config: makeConfig({ kinds: [] }) })),
    ).toBe('noKinds')
    expect(invoiceApplyBlock(summary({ available_cents: 0n }))).toBe('noQuota')
    expect(invoiceApplyBlock(summary({ available_cents: 9999n }))).toBe('belowMin')
    expect(
      invoiceApplyBlock(summary({ config: makeConfig({ min_amount_cents: 0n }), available_cents: 1n })),
    ).toBeNull()
  })
})
