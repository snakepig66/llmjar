import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import type { InvoiceConfig } from '@/features/invoices/types'

import {
  invoiceConfigFormFromConfig,
  invoiceConfigSignature,
  validateInvoiceConfigForm,
  type InvoiceConfigFormState,
  type InvoiceKindFormRow,
} from '../invoices-api'

const validation = copy.pages.adminInvoices.config.validation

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

function makeForm(overrides: Partial<InvoiceConfigFormState> = {}): InvoiceConfigFormState {
  return {
    enabled: true,
    minAmount: '100',
    emailRequired: false,
    kinds: [
      { code: 'vat_normal', name: '增值税普通发票', taxRatePercent: '6' },
      { code: 'vat_special', name: '增值税专用发票', taxRatePercent: '13' },
    ],
    ...overrides,
  }
}

function row(overrides: Partial<InvoiceKindFormRow> = {}): InvoiceKindFormRow {
  return { code: 'special', name: '增值税专用发票', taxRatePercent: '13', ...overrides }
}

describe('invoice config form model', () => {
  it('fills the form with yuan input, percent input and the kinds in order', () => {
    expect(invoiceConfigFormFromConfig(makeConfig())).toEqual(makeForm())
  })

  it('changes the signature when any config field changes', () => {
    const base = invoiceConfigSignature(makeConfig())
    expect(invoiceConfigSignature(makeConfig({ enabled: false }))).not.toBe(base)
    expect(invoiceConfigSignature(makeConfig({ min_amount_cents: 10001n }))).not.toBe(base)
    expect(invoiceConfigSignature(makeConfig({ email_required: true }))).not.toBe(base)
    expect(
      invoiceConfigSignature(
        makeConfig({
          kinds: [{ code: 'vat_normal', name: '增值税普通发票', tax_rate_bps: 601 }],
        }),
      ),
    ).not.toBe(base)
  })
})

describe('validateInvoiceConfigForm', () => {
  it('trims kinds and converts yuan to cents and percent to basis points', () => {
    const result = validateInvoiceConfigForm(
      makeForm({
        emailRequired: true,
        minAmount: ' 123.45 ',
        kinds: [
          { code: ' vat_normal ', name: ' 普通发票 ', taxRatePercent: '6.5' },
          { code: 'special', name: '专票', taxRatePercent: '0.01' },
        ],
      }),
    )
    expect(result).toEqual({
      payload: {
        enabled: true,
        min_amount_cents: 12345,
        email_required: true,
        kinds: [
          { code: 'vat_normal', name: '普通发票', tax_rate_bps: 650 },
          { code: 'special', name: '专票', tax_rate_bps: 1 },
        ],
      },
      errors: {},
    })
  })

  it('allows a zero minimum, an enabled config without kinds and tax rate boundaries', () => {
    const zero = validateInvoiceConfigForm(
      makeForm({
        minAmount: '0',
        kinds: [
          { code: 'zero', name: '零税率', taxRatePercent: '0' },
          { code: 'half', name: '最高税率', taxRatePercent: '50' },
        ],
      }),
    )
    expect(zero.payload).toMatchObject({
      min_amount_cents: 0,
      kinds: [
        { code: 'zero', tax_rate_bps: 0 },
        { code: 'half', tax_rate_bps: 5000 },
      ],
    })
    const max = validateInvoiceConfigForm(makeForm({ minAmount: '10000000000' }))
    expect(max.payload?.min_amount_cents).toBe(1_000_000_000_000)
    const noKinds = validateInvoiceConfigForm(makeForm({ kinds: [] }))
    expect(noKinds.payload?.kinds).toEqual([])
  })

  it('validates the minimum amount format and bounds', () => {
    const cases: Array<[string, string]> = [
      ['', validation.minFormat],
      ['abc', validation.minFormat],
      ['12.345', validation.minFormat],
      ['-1', validation.minNegative],
      ['-0.01', validation.minNegative],
      ['10000000000.01', validation.minTooHigh],
    ]
    for (const [minAmount, expected] of cases) {
      const result = validateInvoiceConfigForm(makeForm({ minAmount }))
      expect(result.payload).toBeNull()
      expect(result.errors.minAmount).toBe(expected)
    }
  })

  it('collects per-row kind errors with 1-based positions', () => {
    const result = validateInvoiceConfigForm(
      makeForm({
        kinds: [
          { code: '', name: '', taxRatePercent: '' },
          { code: 'Bad Code', name: '名'.repeat(51), taxRatePercent: '6.123' },
          { code: 'vat_normal', name: '正常', taxRatePercent: '50.01' },
          { code: 'vat_normal', name: '重复编码', taxRatePercent: '6' },
        ],
      }),
    )
    expect(result.payload).toBeNull()
    expect(result.errors.kinds).toEqual([
      {
        code: validation.codeRequired(1),
        name: validation.nameRequired(1),
        taxRate: validation.taxRateFormat(1),
      },
      {
        code: validation.codeInvalid(2),
        name: validation.nameTooLong(2),
        taxRate: validation.taxRateFormat(2),
      },
      { taxRate: validation.taxRateRange(3) },
      { code: validation.codeDuplicate(4, 'vat_normal') },
    ])
  })

  it('rejects codes longer than 32 characters and a row whose code collides after trimming', () => {
    const longCode = validateInvoiceConfigForm(
      makeForm({ kinds: [row({ code: 'a'.repeat(33) })] }),
    )
    expect(longCode.errors.kinds?.[0]?.code).toBe(validation.codeInvalid(1))

    const duplicate = validateInvoiceConfigForm(
      makeForm({
        kinds: [row({ code: 'vat_normal' }), row({ code: ' vat_normal ' })],
      }),
    )
    expect(duplicate.errors.kinds?.[0]).toBeUndefined()
    expect(duplicate.errors.kinds?.[1]?.code).toBe(
      validation.codeDuplicate(2, 'vat_normal'),
    )
  })

  it('rejects more than 20 kinds', () => {
    const kinds = Array.from({ length: 21 }, (_, index) =>
      row({ code: `kind_${index}`, name: `类型 ${index + 1}` }),
    )
    const result = validateInvoiceConfigForm(makeForm({ kinds }))
    expect(result.payload).toBeNull()
    expect(result.errors.kindsGeneral).toBe(validation.tooManyKinds)
  })
})
