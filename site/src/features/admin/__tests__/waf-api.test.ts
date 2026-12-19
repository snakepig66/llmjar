import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import {
  isValidWafIp,
  normalizeWafBan,
  normalizeWafConfig,
  validateWafBanForm,
  validateWafConfigForm,
  wafConfigFormFromConfig,
  wafConfigSignature,
  wafStatusMeta,
  type WafBanFormState,
  type WafConfigFormState,
} from '../waf-api'

const configValidation = copy.pages.adminWaf.config.validation
const banValidation = copy.pages.adminWaf.bans.createDialog.validation
const statuses = copy.pages.adminWaf.bans.statuses

function makeBanForm(overrides: Partial<WafBanFormState> = {}): WafBanFormState {
  return { ip: '203.0.113.10', minutes: '', reason: '异常高频请求', ...overrides }
}

describe('WAF config form model', () => {
  it('fills the form from the config and changes signature on any field change', () => {
    expect(wafConfigFormFromConfig({ enabled: true, default_ban_minutes: 60 })).toEqual({
      enabled: true,
      defaultMinutes: '60',
    })
    const base = wafConfigSignature({ enabled: true, default_ban_minutes: 60 })
    expect(wafConfigSignature({ enabled: false, default_ban_minutes: 60 })).not.toBe(base)
    expect(wafConfigSignature({ enabled: true, default_ban_minutes: 120 })).not.toBe(base)
  })

  it('defaults an empty config payload to disabled and 60 minutes', () => {
    expect(normalizeWafConfig({})).toEqual({ enabled: false, default_ban_minutes: 60 })
    expect(normalizeWafConfig({ enabled: true, default_ban_minutes: 120 })).toEqual({
      enabled: true,
      default_ban_minutes: 120,
    })
  })

  it('accepts an integer default duration within 1..43200 and trims the input', () => {
    const form = (defaultMinutes: string): WafConfigFormState => ({ enabled: true, defaultMinutes })
    expect(validateWafConfigForm(form(' 120 ')).payload).toEqual({
      enabled: true,
      default_ban_minutes: 120,
    })
    expect(validateWafConfigForm(form('1')).payload?.default_ban_minutes).toBe(1)
    expect(validateWafConfigForm(form('43200')).payload?.default_ban_minutes).toBe(43200)
  })

  it('rejects a non-integer or out-of-range default duration', () => {
    const form = (defaultMinutes: string): WafConfigFormState => ({ enabled: false, defaultMinutes })
    for (const raw of ['', 'abc', '60.5', '-1', '1e3', ' ', '999999999999999999999']) {
      const result = validateWafConfigForm(form(raw))
      expect(result.payload).toBeNull()
      expect(result.errors.defaultMinutes).toBe(configValidation.minutesFormat)
    }
    for (const raw of ['0', '43201']) {
      const result = validateWafConfigForm(form(raw))
      expect(result.payload).toBeNull()
      expect(result.errors.defaultMinutes).toBe(configValidation.minutesRange)
    }
  })
})

describe('WAF IP validation', () => {
  it('accepts canonical IPv4, compressed IPv6 and IPv4-embedded IPv6 addresses', () => {
    const valid = [
      '203.0.113.10',
      '0.0.0.0',
      '255.255.255.255',
      '2001:db8::10',
      '::1',
      '::',
      '2001:0db8:0000:0000:0000:0000:0000:0001',
      '::ffff:192.0.2.1',
    ]
    for (const ip of valid) expect(isValidWafIp(ip), ip).toBe(true)
  })

  it('rejects whitespace, CIDR, ports, prefixes, brackets, zones and malformed forms', () => {
    const invalid = [
      '',
      ' 203.0.113.10',
      '203.0.113.10 ',
      '203.0.113.10:80',
      '203.0.113.0/24',
      'http://203.0.113.10',
      '203.0.113.010',
      '256.1.1.1',
      '2001:db8::1/64',
      '2001:db8:80:1',
      '[2001:db8::1]',
      'fe80::1%eth0',
      '2001:db8::1::2',
      '2001:db8',
      '1:2:3:4:5:6:7:8:9',
      '::ffff:999.1.1.1',
      '1.2.3',
      'example.com',
    ]
    for (const ip of invalid) expect(isValidWafIp(ip), ip).toBe(false)
  })
})

describe('WAF ban form validation', () => {
  it('trims the reason and omits minutes when left blank so the backend default applies', () => {
    const result = validateWafBanForm(
      makeBanForm({ ip: '2001:db8::10', minutes: '  ', reason: '  异常高频请求  ' }),
    )
    expect(result).toEqual({
      payload: { ip: '2001:db8::10', reason: '异常高频请求' },
      errors: {},
    })
    expect('minutes' in (result.payload ?? {})).toBe(false)
  })

  it('sends the explicit duration and accepts its boundaries', () => {
    expect(validateWafBanForm(makeBanForm({ minutes: '120' })).payload?.minutes).toBe(120)
    expect(validateWafBanForm(makeBanForm({ minutes: '1' })).payload?.minutes).toBe(1)
    expect(validateWafBanForm(makeBanForm({ minutes: '43200' })).payload?.minutes).toBe(43200)
  })

  it('rejects malformed or out-of-range durations', () => {
    for (const [raw, expected] of [
      ['0', banValidation.minutesRange],
      ['43201', banValidation.minutesRange],
      ['60.5', banValidation.minutesFormat],
      ['abc', banValidation.minutesFormat],
      ['-5', banValidation.minutesFormat],
    ] as const) {
      const result = validateWafBanForm(makeBanForm({ minutes: raw }))
      expect(result.payload).toBeNull()
      expect(result.errors.minutes).toBe(expected)
    }
  })

  it('requires an IP address and rejects invalid or padded addresses', () => {
    expect(validateWafBanForm(makeBanForm({ ip: '' })).errors.ip).toBe(banValidation.ipRequired)
    expect(validateWafBanForm(makeBanForm({ ip: '   ' })).errors.ip).toBe(
      banValidation.ipRequired,
    )
    for (const ip of ['203.0.113.10 ', '203.0.113.0/24', '203.0.113.10:80', 'not-an-ip']) {
      const result = validateWafBanForm(makeBanForm({ ip }))
      expect(result.payload).toBeNull()
      expect(result.errors.ip).toBe(banValidation.ipInvalid)
    }
  })

  it('requires a reason of 1..255 characters after trimming', () => {
    expect(validateWafBanForm(makeBanForm({ reason: '   ' })).errors.reason).toBe(
      banValidation.reasonRequired,
    )
    expect(validateWafBanForm(makeBanForm({ reason: '理'.repeat(255) })).payload?.reason).toBe(
      '理'.repeat(255),
    )
    const tooLong = validateWafBanForm(makeBanForm({ reason: '理'.repeat(256) }))
    expect(tooLong.payload).toBeNull()
    expect(tooLong.errors.reason).toBe(banValidation.reasonTooLong)
  })
})

describe('WAF ban normalization', () => {
  it('keeps the backend-computed status and derives it only when absent', () => {
    const now = 1_760_000_000
    const base = {
      id: 7,
      ip: '203.0.113.10',
      reason: '异常高频请求',
      minutes: 60,
      expires_at: now + 3600,
      created_by: 1,
      created_at: now,
      lifted_at: 0,
      lifted_by: 0,
    }
    expect(normalizeWafBan({ ...base, status: 'lifted' }, now).status).toBe('lifted')
    expect(normalizeWafBan(base, now).status).toBe('active')
    expect(normalizeWafBan({ ...base, expires_at: now - 1 }, now).status).toBe('expired')
    expect(normalizeWafBan({ ...base, expires_at: now - 1, lifted_at: now - 10 }, now).status).toBe(
      'lifted',
    )
  })

  it('maps statuses to their Chinese labels and tones', () => {
    expect(wafStatusMeta('active')).toEqual({ label: statuses.active, tone: 'danger' })
    expect(wafStatusMeta('lifted')).toEqual({ label: statuses.lifted, tone: 'success' })
    expect(wafStatusMeta('expired')).toEqual({ label: statuses.expired, tone: 'neutral' })
  })
})
