import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import {
  isValidDomain,
  isValidIPv4,
  isValidIPv6,
  runeLength,
  validateDirectIPApplicationForm,
  type DirectIPApplicationFormState,
} from '../validation'
import type { DirectIPKind } from '../types'

const validation = copy.pages.consoleDirectIp.validation

function makeForm(
  overrides: Partial<DirectIPApplicationFormState> = {},
): DirectIPApplicationFormState {
  return { kind: 'ipv4', address: '192.0.2.10', node: '', note: '', ...overrides }
}

describe('IP direct connection address validators', () => {
  it('accepts dotted-quad IPv4 and rejects ports, URLs, CIDR, whitespace and leading zeros', () => {
    for (const raw of ['192.0.2.10', '203.0.113.255', '0.0.0.0', '255.255.255.255']) {
      expect(isValidIPv4(raw), raw).toBe(true)
    }
    for (const raw of [
      '999.1.1.1',
      '1.2.3',
      '192.0.2.1:80',
      'http://192.0.2.1',
      '192.0.2.1/24',
      '192.0.2.1 ',
      ' 192.0.2.1',
      '192.0.2.1\n',
      '192.0.02.1',
      '::ffff:192.0.2.1',
      '2001:db8::1',
      'example.com',
      '',
    ]) {
      expect(isValidIPv4(raw), raw).toBe(false)
    }
  })

  it('accepts compressed IPv6 and rejects mapped IPv4, zones, CIDR, brackets and bad group counts', () => {
    for (const raw of [
      '2001:db8::1',
      '2001:0DB8:0000:0000:0000:0000:0000:0001',
      '::1',
      '::',
      'fe80::1',
      '1:2:3:4:5:6:7:8',
      '1:2:3:4:5:6:7::',
    ]) {
      expect(isValidIPv6(raw), raw).toBe(true)
    }
    for (const raw of [
      '192.0.2.1',
      '2001:db8:::1',
      '::ffff:192.0.2.1',
      '2001:db8::1/64',
      '2001:db8::1 ',
      '2001:db8::1\n',
      'fe80::1%eth0',
      '[2001:db8::1]',
      'example.com',
      '1:2:3:4:5:6:7',
      '1:2:3:4:5:6:7:8::',
      '2001:db8::g',
      '',
    ]) {
      expect(isValidIPv6(raw), raw).toBe(false)
    }
  })

  it('accepts lower-case or upper-case domains with valid labels and rejects URLs, ports, paths and odd TLDs', () => {
    for (const raw of [
      'example.com',
      'Example.COM',
      'Sub.Example.co.uk',
      'my-host.example.com',
      'xn--fiq228c.com',
    ]) {
      expect(isValidDomain(raw), raw).toBe(true)
    }
    for (const raw of [
      'localhost',
      'example',
      'exa mple.com',
      ' Example.com',
      'example.com ',
      'http://example.com',
      'https://example.com',
      'example.com:443',
      'example.com/path',
      'example.com?x=1',
      'user@example.com',
      'example.com.',
      '.example.com',
      '-example.com',
      'example-.com',
      'example..com',
      'example.c',
      '123.456',
      'exa_mple.com',
      '例子.com',
      'example.com\x07',
      'example.com\n',
      '',
    ]) {
      expect(isValidDomain(raw), raw).toBe(false)
    }
  })
})

describe('validateDirectIPApplicationForm', () => {
  it('returns a payload with trimmed node and note while preserving the address verbatim', () => {
    const result = validateDirectIPApplicationForm(
      makeForm({ address: '192.0.2.10', node: ' 东京-01 ', note: '  hello  ' }),
      ['东京-01', '香港-02'],
    )
    expect(result).toEqual({
      payload: { kind: 'ipv4', address: '192.0.2.10', node: '东京-01', note: 'hello' },
      errors: {},
    })
  })

  it('allows an empty node even when node options are configured', () => {
    const result = validateDirectIPApplicationForm(
      makeForm({ node: '   ' }),
      ['东京-01'],
    )
    expect(result.payload).toEqual({
      kind: 'ipv4',
      address: '192.0.2.10',
      node: '',
      note: '',
    })
  })

  it('accepts upper-case domains as typed and lets the backend lower-case them', () => {
    const result = validateDirectIPApplicationForm(
      makeForm({ kind: 'domain', address: 'Example.COM' }),
      [],
    )
    expect(result.payload?.address).toBe('Example.COM')
    expect(result.errors).toEqual({})
  })

  it('reports kind, address, node and note errors using the copy block', () => {
    expect(
      validateDirectIPApplicationForm(
        makeForm({ kind: 'url' as DirectIPKind, address: '192.0.2.10' }),
        [],
      ),
    ).toEqual({ payload: null, errors: { kind: validation.kindInvalid } })

    expect(
      validateDirectIPApplicationForm(makeForm({ address: '   ' }), []).errors,
    ).toEqual({ address: validation.addressRequired })

    expect(
      validateDirectIPApplicationForm(makeForm({ address: 'x'.repeat(256) }), []).errors,
    ).toEqual({ address: validation.addressTooLong })

    expect(
      validateDirectIPApplicationForm(makeForm({ kind: 'ipv4', address: '192.0.2.1:80' }), [])
        .errors,
    ).toEqual({ address: validation.ipv4Invalid })

    expect(
      validateDirectIPApplicationForm(
        makeForm({ kind: 'ipv6', address: '::ffff:192.0.2.1' }),
        [],
      ).errors,
    ).toEqual({ address: validation.ipv6Invalid })

    expect(
      validateDirectIPApplicationForm(
        makeForm({ kind: 'domain', address: 'http://example.com' }),
        [],
      ).errors,
    ).toEqual({ address: validation.domainInvalid })

    expect(
      validateDirectIPApplicationForm(makeForm({ address: '192.0.2.10', node: '旧节点' }), [
        '东京-01',
      ]).errors,
    ).toEqual({ node: validation.nodeNotOption })

    expect(
      validateDirectIPApplicationForm(makeForm({ node: 'n'.repeat(51) }), []).errors,
    ).toEqual({ node: validation.nodeTooLong })

    expect(
      validateDirectIPApplicationForm(makeForm({ node: 'node\n1' }), []).errors,
    ).toEqual({ node: validation.nodeTooLong })

    expect(
      validateDirectIPApplicationForm(makeForm({ note: '理'.repeat(501) }), []).errors,
    ).toEqual({ note: validation.noteTooLong })
  })

  it('counts note and node length by Unicode runes, so 500 emoji are allowed', () => {
    const emoji = '😀'.repeat(500)
    expect(runeLength(emoji)).toBe(500)
    expect(
      validateDirectIPApplicationForm(makeForm({ note: emoji }), []).payload?.note,
    ).toBe(emoji)
    expect(
      validateDirectIPApplicationForm(makeForm({ node: '😀'.repeat(51) }), []).errors,
    ).toEqual({ node: validation.nodeTooLong })
  })
})
