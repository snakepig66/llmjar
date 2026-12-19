import { describe, expect, it } from 'vitest'

import {
  centsFromRaw,
  centsToYuanInput,
  checkLedgerAmount,
  formatCents,
  formatSignedCents,
  ledgerCharCount,
  normalizeLedgerEntry,
  normalizeLedgerSummary,
  shanghaiDayEndUnix,
  shanghaiDayStartUnix,
  shanghaiInputToUnix,
  unixToShanghaiInput,
  yuanToCents,
} from '../site-ledger-api'

describe('site ledger amount conversion', () => {
  it('parses yuan input into exact integer cents without floating point', () => {
    expect(yuanToCents('120')).toBe(12000n)
    expect(yuanToCents(' 12.3 ')).toBe(1230n)
    expect(yuanToCents('-45.50')).toBe(-4550n)
    expect(yuanToCents('0.01')).toBe(1n)
    expect(yuanToCents('+0.10')).toBe(10n)
    expect(yuanToCents('1,000')).toBeNull()
    expect(yuanToCents('12.345')).toBeNull()
    expect(yuanToCents('')).toBeNull()
    expect(yuanToCents('abc')).toBeNull()
  })

  it('renders exact cents back into a form input', () => {
    expect(centsToYuanInput(12000n)).toBe('120')
    expect(centsToYuanInput(-4550n)).toBe('-45.5')
    expect(centsToYuanInput(1n)).toBe('0.01')
    expect(centsToYuanInput(-1n)).toBe('-0.01')
    expect(centsToYuanInput(0n)).toBe('0')
  })

  it('rejects zero, out-of-range and malformed amounts and accepts the boundary', () => {
    expect(checkLedgerAmount('0')).toEqual({ ok: false, error: 'zero' })
    expect(checkLedgerAmount('-0.00')).toEqual({ ok: false, error: 'zero' })
    expect(checkLedgerAmount('')).toEqual({ ok: false, error: 'format' })
    expect(checkLedgerAmount('12.345')).toEqual({ ok: false, error: 'format' })
    expect(checkLedgerAmount('10000000000')).toEqual({
      ok: true,
      cents: 1_000_000_000_000n,
      amountCents: 1_000_000_000_000,
    })
    expect(checkLedgerAmount('-10000000000')).toMatchObject({
      ok: true,
      cents: -1_000_000_000_000n,
      amountCents: -1_000_000_000_000,
    })
    expect(checkLedgerAmount('10000000000.01')).toEqual({ ok: false, error: 'range' })
    expect(checkLedgerAmount('-10000000000.01')).toEqual({ ok: false, error: 'range' })
    expect(checkLedgerAmount('12.34')).toEqual({
      ok: true,
      cents: 1234n,
      amountCents: 1234,
    })
  })

  it('formats cents with yuan precision and explicit income signs', () => {
    expect(formatCents(12000n)).toBe('¥120.00')
    expect(formatCents(-4550n)).toBe('-¥45.50')
    expect(formatCents(0n)).toBe('¥0')
    expect(formatCents(999_999_999_999n)).toBe('¥9,999,999,999.99')
    expect(formatSignedCents(12000n)).toBe('+¥120.00')
    expect(formatSignedCents(-4550n)).toBe('-¥45.50')
    expect(formatSignedCents(0n)).toBe('¥0')
  })

  it('parses int64 cents from numbers and strings without losing digits', () => {
    expect(centsFromRaw(9900)).toBe(9900n)
    expect(centsFromRaw('1000000000000')).toBe(1_000_000_000_000n)
    expect(centsFromRaw('-4550')).toBe(-4550n)
    expect(centsFromRaw('not-a-number')).toBe(0n)
    expect(centsFromRaw(undefined)).toBe(0n)
  })
})

describe('site ledger time conversion', () => {
  it('maps Asia/Shanghai calendar days to inclusive Unix-second bounds', () => {
    expect(shanghaiDayStartUnix('2023-11-15')).toBe(1_699_977_600)
    expect(shanghaiDayEndUnix('2023-11-15')).toBe(1_700_063_999)
    expect(shanghaiDayStartUnix('')).toBeNull()
    expect(shanghaiDayEndUnix('2023-02-30')).toBeNull()
  })

  it('round-trips a Unix second timestamp through the datetime-local input', () => {
    expect(unixToShanghaiInput(1_700_000_000)).toBe('2023-11-15T06:13:20')
    expect(shanghaiInputToUnix('2023-11-15T06:13:20')).toBe(1_700_000_000)
    expect(unixToShanghaiInput(0)).toBe('')
    expect(shanghaiInputToUnix('')).toBeNull()
    expect(shanghaiInputToUnix('2023-02-30T00:00:00')).toBeNull()
  })
})

describe('site ledger payload normalization', () => {
  it('normalizes an entry with int64 cents passed as a string or number', () => {
    expect(
      normalizeLedgerEntry({
        id: 3,
        category_id: 2,
        category_name: '服务器成本',
        amount_cents: '-4550',
        occurred_at: 1_700_000_000,
        note: '月租',
        created_by: 1,
        created_at: 1_700_000_010,
        updated_at: 1_700_000_020,
        ignored: 'secret',
      }),
    ).toEqual({
      id: 3,
      category_id: 2,
      category_name: '服务器成本',
      amount_cents: -4550n,
      occurred_at: 1_700_000_000,
      note: '月租',
      created_by: 1,
      created_at: 1_700_000_010,
      updated_at: 1_700_000_020,
    })
    expect(normalizeLedgerEntry({ id: 4, amount_cents: 9900 }).amount_cents).toBe(9900n)
  })

  it('normalizes the summary magnitudes and signed net', () => {
    expect(
      normalizeLedgerSummary({
        total_count: 2,
        total_income_cents: 12000,
        total_expense_cents: 4550,
        net_cents: 7450,
      }),
    ).toEqual({
      total_count: 2,
      total_income_cents: 12000n,
      total_expense_cents: 4550n,
      net_cents: 7450n,
    })
  })

  it('counts characters by Unicode code point like the backend', () => {
    expect(ledgerCharCount('月租')).toBe(2)
    expect(ledgerCharCount('a😀')).toBe(2)
  })
})
