import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import type { AdSlotSaleConfig } from '@/features/ads/ad-slots'

import {
  adSlotsConfigFromSale,
  adSlotsSaleSignature,
  validateAdSlotsConfigForm,
  type AdSlotsConfigForm,
} from '../ad-slots-api'

const config = copy.pages.adminAdSlots.config
const validation = config.validation
const errorsCopy = copy.pages.adminAdSlots.errors

function form(overrides: Partial<AdSlotsConfigForm> = {}): AdSlotsConfigForm {
  return {
    enabled: true,
    imagePrice: '2',
    textPrice: '1',
    minDays: '1',
    maxDays: '30',
    ...overrides,
  }
}

describe('adSlotsConfigFromSale', () => {
  it('converts micro prices to yuan inputs and keeps day bounds', () => {
    const sale: AdSlotSaleConfig = {
      enabled: true,
      image_price_micro_per_day: 2_500_000,
      text_price_micro_per_day: 1_500_000,
      min_days: 2,
      max_days: 7,
    }
    expect(adSlotsConfigFromSale(sale)).toEqual({
      enabled: true,
      imagePrice: '2.5',
      textPrice: '1.5',
      minDays: '2',
      maxDays: '7',
    })
  })

  it('shows zero daily prices as empty inputs for a disabled sale', () => {
    expect(
      adSlotsConfigFromSale({
        enabled: false,
        image_price_micro_per_day: 0,
        text_price_micro_per_day: 0,
        min_days: 1,
        max_days: 30,
      }),
    ).toEqual({
      enabled: false,
      imagePrice: '',
      textPrice: '',
      minDays: '1',
      maxDays: '30',
    })
  })
})

describe('adSlotsSaleSignature', () => {
  it('changes only when a sale field that drives the form changes', () => {
    const base: AdSlotSaleConfig = {
      enabled: true,
      image_price_micro_per_day: 2_000_000,
      text_price_micro_per_day: 1_000_000,
      min_days: 1,
      max_days: 10,
    }
    expect(adSlotsSaleSignature(base)).toBe(adSlotsSaleSignature({ ...base }))
    expect(adSlotsSaleSignature({ ...base, enabled: false })).not.toBe(
      adSlotsSaleSignature(base),
    )
    expect(adSlotsSaleSignature({ ...base, max_days: 11 })).not.toBe(
      adSlotsSaleSignature(base),
    )
  })
})

describe('validateAdSlotsConfigForm', () => {
  it('converts yuan inputs to exact micro prices and returns the payload', () => {
    expect(
      validateAdSlotsConfigForm(
        form({ imagePrice: '2.5', textPrice: '1.000001', minDays: '2', maxDays: '7' }),
      ),
    ).toEqual({
      payload: {
        enabled: true,
        image_price_micro_per_day: 2_500_000,
        text_price_micro_per_day: 1_000_001,
        min_days: 2,
        max_days: 7,
      },
      errors: {},
    })
  })

  it('allows zero or blank prices while sales are disabled', () => {
    expect(
      validateAdSlotsConfigForm(
        form({ enabled: false, imagePrice: '', textPrice: '0' }),
      ),
    ).toEqual({
      payload: {
        enabled: false,
        image_price_micro_per_day: 0,
        text_price_micro_per_day: 0,
        min_days: 1,
        max_days: 30,
      },
      errors: {},
    })
  })

  it('requires positive prices when sales are enabled', () => {
    expect(
      validateAdSlotsConfigForm(form({ imagePrice: '', textPrice: '0' })),
    ).toEqual({
      payload: null,
      errors: {
        imagePrice: validation.imagePricePositive,
        textPrice: validation.textPricePositive,
      },
    })
  })

  it('rejects negative, malformed and excessively large prices', () => {
    const negative = validateAdSlotsConfigForm(
      form({ imagePrice: '-1', textPrice: '-0.5' }),
    )
    expect(negative.payload).toBeNull()
    expect(negative.errors).toEqual({
      imagePrice: errorsCopy.imagePriceNegative,
      textPrice: errorsCopy.textPriceNegative,
    })

    const malformed = validateAdSlotsConfigForm(
      form({ imagePrice: '1.2345678', textPrice: 'abc' }),
    )
    expect(malformed.payload).toBeNull()
    expect(malformed.errors).toEqual({
      imagePrice: validation.imagePriceFormat,
      textPrice: validation.textPriceFormat,
    })

    const tooLarge = validateAdSlotsConfigForm(
      form({ imagePrice: '99999999999', textPrice: '1' }),
    )
    expect(tooLarge.payload).toBeNull()
    expect(tooLarge.errors).toEqual({
      imagePrice: validation.imagePriceFormat,
    })
  })

  it('validates day bounds and requires max_days to be at least min_days', () => {
    const badDays = validateAdSlotsConfigForm(
      form({ minDays: '0', maxDays: '366' }),
    )
    expect(badDays.payload).toBeNull()
    expect(badDays.errors).toEqual({
      minDays: validation.minDaysInvalid,
      maxDays: validation.maxDaysInvalid,
    })

    const nonIntegerDays = validateAdSlotsConfigForm(
      form({ minDays: '1.5', maxDays: 'x' }),
    )
    expect(nonIntegerDays.payload).toBeNull()
    expect(nonIntegerDays.errors).toEqual({
      minDays: validation.minDaysInvalid,
      maxDays: validation.maxDaysInvalid,
    })

    const inverted = validateAdSlotsConfigForm(form({ minDays: '10', maxDays: '5' }))
    expect(inverted.payload).toBeNull()
    expect(inverted.errors).toEqual({ maxDays: validation.maxDaysTooSmall })
  })
})
