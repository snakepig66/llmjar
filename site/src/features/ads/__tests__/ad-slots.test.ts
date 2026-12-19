import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import {
  adKindLabel,
  adOrderStatusLabel,
  adOrderStatusTone,
  adSlotReasonLabel,
  adSlotReasonTone,
  adSlotTitle,
  adTextLength,
  computeAdTotalMicro,
  previewAdTotal,
  remainingAdDays,
  validateAdCreative,
  validateAdOrderForm,
  type AdCreativeErrors,
  type AdCreativeForm,
  type AdSlotKey,
  type AdSlotKind,
  type AdSlotOverview,
  type AdSlotSaleConfig,
  type AdSlotView,
} from '../ad-slots'

const page = copy.pages.consoleAds
const validation = page.validation

const SALE: AdSlotSaleConfig = {
  enabled: true,
  image_price_micro_per_day: 2_000_000,
  text_price_micro_per_day: 1_000_000,
  min_days: 1,
  max_days: 10,
}

function makeSlot(
  slotKey: AdSlotKey,
  overrides: Partial<AdSlotView> = {},
): AdSlotView {
  const kind: AdSlotKind = slotKey.startsWith('image') ? 'image' : 'text'
  return {
    slot_key: slotKey,
    kind,
    rentable: true,
    available: true,
    reason: '',
    price_per_day_micro: kind === 'image' ? 2_000_000 : 1_000_000,
    active_order: null,
    pending_order: null,
    ...overrides,
  }
}

const OVERVIEW: AdSlotOverview = {
  sale: SALE,
  slots: [
    makeSlot('image_1'),
    makeSlot('image_2', {
      rentable: false,
      available: false,
      reason: 'not_rentable',
    }),
    makeSlot('text_1'),
    makeSlot('text_2', {
      rentable: false,
      available: false,
      reason: 'not_rentable',
    }),
  ],
}

function emptyCreative(): AdCreativeForm {
  return { imageUrl: '', targetUrl: '', text: '' }
}

describe('ad slot labels and status', () => {
  it('names the six fixed slots and their kinds', () => {
    expect(adSlotTitle('image_1')).toBe(page.slot.image(1))
    expect(adSlotTitle('text_3')).toBe(page.slot.text(3))
    expect(adSlotTitle('image_9')).toBe('image_9')
    expect(adKindLabel('image')).toBe(page.slot.kindImage)
    expect(adKindLabel('text')).toBe(page.slot.kindText)
  })

  it('maps slot reasons to buyer labels and tones', () => {
    expect(adSlotReasonLabel(true, '')).toBe(page.slot.available)
    expect(adSlotReasonTone(true, '')).toBe('success')
    expect(adSlotReasonLabel(false, 'pending')).toBe(page.slot.reasons.pending)
    expect(adSlotReasonTone(false, 'pending')).toBe('warning')
    expect(adSlotReasonLabel(false, 'occupied')).toBe(page.slot.reasons.occupied)
    expect(adSlotReasonTone(false, 'occupied')).toBe('brand')
    expect(adSlotReasonLabel(false, 'not_rentable')).toBe(
      page.slot.reasons.not_rentable,
    )
    expect(adSlotReasonLabel(false, 'sale_disabled')).toBe(
      page.slot.reasons.sale_disabled,
    )
    expect(adSlotReasonTone(false, 'sale_disabled')).toBe('neutral')
  })

  it('maps order statuses to labels and tones', () => {
    expect(adOrderStatusLabel('pending_review')).toBe(page.status.pending_review)
    expect(adOrderStatusLabel('active')).toBe(page.status.active)
    expect(adOrderStatusLabel('rejected')).toBe(page.status.rejected)
    expect(adOrderStatusLabel('cancelled')).toBe(page.status.cancelled)
    expect(adOrderStatusLabel('expired')).toBe(page.status.expired)
    expect(adOrderStatusTone('pending_review')).toBe('warning')
    expect(adOrderStatusTone('active')).toBe('success')
    expect(adOrderStatusTone('rejected')).toBe('danger')
    expect(adOrderStatusTone('cancelled')).toBe('neutral')
    expect(adOrderStatusLabel('unknown')).toBe('unknown')
  })
})

describe('ad prices and remaining time', () => {
  it('counts text length by Unicode code points like Go', () => {
    expect(adTextLength('广告')).toBe(2)
    expect(adTextLength('a😀b')).toBe(3)
    expect(adTextLength('')).toBe(0)
  })

  it('computes the exact order total with BigInt micro units', () => {
    expect(computeAdTotalMicro(2_000_000, 3)).toBe(6_000_000n)
    expect(computeAdTotalMicro(1, 365)).toBe(365n)
    expect(computeAdTotalMicro(0, 5)).toBe(0n)
    expect(computeAdTotalMicro(-1, 5)).toBeNull()
    expect(computeAdTotalMicro(2_000_000, 0)).toBeNull()
    expect(computeAdTotalMicro(2_000_000, 1.5)).toBeNull()
    expect(computeAdTotalMicro(1.5, 2)).toBeNull()
  })

  it('previews a total only for an available slot and an in-range day count', () => {
    expect(previewAdTotal(OVERVIEW, { slotKey: 'image_1', days: '3' })).toEqual({
      days: 3,
      dailyMicro: 2_000_000,
      totalMicro: 6_000_000n,
    })
    expect(previewAdTotal(OVERVIEW, { slotKey: 'text_1', days: ' 2 ' })).toEqual({
      days: 2,
      dailyMicro: 1_000_000,
      totalMicro: 2_000_000n,
    })
    // image_2 is not rentable; days outside sale range or non-integer yield no total.
    expect(previewAdTotal(OVERVIEW, { slotKey: 'image_2', days: '1' })).toBeNull()
    expect(previewAdTotal(OVERVIEW, { slotKey: 'image_1', days: '0' })).toBeNull()
    expect(previewAdTotal(OVERVIEW, { slotKey: 'image_1', days: '11' })).toBeNull()
    expect(previewAdTotal(OVERVIEW, { slotKey: 'image_1', days: '1.5' })).toBeNull()
    expect(previewAdTotal(OVERVIEW, { slotKey: 'image_1', days: '' })).toBeNull()
  })

  it('rounds remaining active days up and clamps expired or invalid timestamps', () => {
    const nowMs = 1_700_000_000_000
    const nowSec = 1_700_000_000
    expect(remainingAdDays(nowSec + 86_400, nowMs)).toBe(1)
    expect(remainingAdDays(nowSec + 86_400 * 2 + 1, nowMs)).toBe(3)
    expect(remainingAdDays(nowSec, nowMs)).toBe(0)
    expect(remainingAdDays(nowSec - 10, nowMs)).toBe(0)
    expect(remainingAdDays(0, nowMs)).toBe(0)
    expect(remainingAdDays(Number.NaN, nowMs)).toBe(0)
  })
})

describe('ad creative validation', () => {
  it('accepts safe image and text materials and trims fields', () => {
    expect(
      validateAdCreative('image', {
        imageUrl: ' https://cdn.example.com/a.png ',
        targetUrl: ' /models ',
        text: 'ignored for image slots',
      }),
    ).toEqual({
      payload: {
        image_url: 'https://cdn.example.com/a.png',
        target_url: '/models',
      },
      errors: {},
    })

    expect(
      validateAdCreative('text', {
        imageUrl: 'ignored for text slots',
        targetUrl: '/models',
        text: '好'.repeat(60),
      }),
    ).toEqual({
      payload: { target_url: '/models', text: '好'.repeat(60) },
      errors: {},
    })
  })

  it.each<[string, AdSlotKind, AdCreativeForm, Partial<AdCreativeErrors>]>([
    [
      'image slot missing image url',
      'image',
      { ...emptyCreative(), targetUrl: '/models' },
      { imageUrl: validation.imageUrlRequired },
    ],
    [
      'image slot missing target url',
      'image',
      { ...emptyCreative(), imageUrl: '/ads/a.png' },
      { targetUrl: validation.targetUrlRequired },
    ],
    [
      'image slot unsafe image url',
      'image',
      { ...emptyCreative(), imageUrl: 'javascript:alert(1)', targetUrl: '/models' },
      { imageUrl: validation.imageUrlInvalid },
    ],
    [
      'image slot protocol-relative target url',
      'image',
      { ...emptyCreative(), imageUrl: '/ads/a.png', targetUrl: '//evil.example.com' },
      { targetUrl: validation.targetUrlInvalid },
    ],
    [
      'text slot missing text',
      'text',
      { ...emptyCreative(), targetUrl: '/models' },
      { text: validation.textRequired },
    ],
    [
      'text slot over 60 runes',
      'text',
      { ...emptyCreative(), targetUrl: '/models', text: '字'.repeat(61) },
      { text: validation.textTooLong },
    ],
    [
      'text slot unsafe target url',
      'text',
      { ...emptyCreative(), targetUrl: 'data:text/html,hi', text: '推广' },
      { targetUrl: validation.targetUrlInvalid },
    ],
  ])('rejects %s without a payload', (_name, kind, form, expectedErrors) => {
    const result = validateAdCreative(kind, form)
    expect(result.payload).toBeNull()
    expect(result.errors).toEqual(expectedErrors)
  })

  it('rejects URLs longer than 2048 characters', () => {
    const longUrl = `https://example.com/${'a'.repeat(2050)}`
    const result = validateAdCreative('image', {
      imageUrl: longUrl,
      targetUrl: '/models',
      text: '',
    })
    expect(result.payload).toBeNull()
    expect(result.errors).toEqual({ imageUrl: validation.imageUrlTooLong })
  })
})

describe('ad order form validation', () => {
  function form(overrides: Partial<Parameters<typeof validateAdOrderForm>[1]> = {}) {
    return {
      slotKey: 'image_1',
      days: '3',
      imageUrl: 'https://cdn.example.com/a.png',
      targetUrl: 'https://example.com/landing',
      text: '',
      ...overrides,
    }
  }

  it('builds an image order payload with only image fields', () => {
    const result = validateAdOrderForm(OVERVIEW, form())
    expect(result.kind).toBe('image')
    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      slot_key: 'image_1',
      days: 3,
      image_url: 'https://cdn.example.com/a.png',
      target_url: 'https://example.com/landing',
    })
  })

  it('builds a text order payload for an available text slot', () => {
    const result = validateAdOrderForm(
      OVERVIEW,
      form({
        slotKey: 'text_1',
        days: '10',
        imageUrl: '',
        text: '限时优惠',
        targetUrl: '/models',
      }),
    )
    expect(result.kind).toBe('text')
    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      slot_key: 'text_1',
      days: 10,
      target_url: '/models',
      text: '限时优惠',
    })
  })

  it('rejects unavailable or missing slots, out-of-range days and bad materials together', () => {
    const result = validateAdOrderForm(
      OVERVIEW,
      form({
        slotKey: 'image_2',
        days: '11',
        imageUrl: 'javascript:alert(1)',
        targetUrl: '',
      }),
    )
    expect(result.payload).toBeNull()
    expect(result.errors).toEqual({
      slotKey: validation.slotUnavailable,
      days: validation.daysRange(1, 10),
      imageUrl: validation.imageUrlInvalid,
      targetUrl: validation.targetUrlRequired,
    })

    const missingSlot = validateAdOrderForm(OVERVIEW, form({ slotKey: '' }))
    expect(missingSlot.payload).toBeNull()
    expect(missingSlot.errors.slotKey).toBe(validation.slotRequired)
  })

  it('rejects non-integer days with the integer-days message', () => {
    const result = validateAdOrderForm(OVERVIEW, form({ days: '1.5' }))
    expect(result.payload).toBeNull()
    expect(result.errors).toEqual({ days: validation.daysInvalid })
  })
})
