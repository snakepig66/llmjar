import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { SC_SHOP_MEDAL_CODE_RUNES } from '@/features/sc/sc'

import {
  reviewRewardConfigFormFromConfig,
  scShopItemFormFromItem,
  validateReviewRewardConfigForm,
  validateSCAdjustForm,
  validateSCShopItemForm,
  type SCShopItemFormState,
} from '../sc-shop-api'

const page = copy.pages.adminScShop
const itemValidation = page.itemForm.validation
const configValidation = page.reviewConfig.validation
const adjustValidation = page.adjust.validation

function validItemForm(
  overrides: Partial<SCShopItemFormState> = {},
): SCShopItemFormState {
  return {
    name: '抢先体验券',
    description: '兑换体验',
    price: '100',
    stock: '5',
    sortOrder: '1',
    imageUrl: '',
    medalCode: '',
    enabled: true,
    ...overrides,
  }
}

describe('scShopItemFormFromItem', () => {
  it('defaults a new item to sold out, unsorted and disabled like the backend', () => {
    expect(scShopItemFormFromItem()).toEqual({
      name: '',
      description: '',
      price: '',
      stock: '0',
      sortOrder: '0',
      imageUrl: '',
      medalCode: '',
      enabled: false,
    })
  })

  it('maps a stored item into editable string fields', () => {
    const form = scShopItemFormFromItem({
      id: 7,
      name: '月卡',
      description: '三十天',
      price_sc: 1_000_000_000_000,
      stock: -1,
      enabled: true,
      sort_order: 9,
      image_url: '/sc/card.png',
    })
    expect(form).toEqual({
      name: '月卡',
      description: '三十天',
      price: '1000000000000',
      stock: '-1',
      sortOrder: '9',
      imageUrl: '/sc/card.png',
      medalCode: '',
      enabled: true,
    })
  })
})

describe('validateSCShopItemForm', () => {
  it('trims text fields and returns the exact integer payload', () => {
    const result = validateSCShopItemForm(
      validItemForm({
        name: '  抢先体验券  ',
        description: '  兑换体验  ',
        price: ' 100 ',
        stock: ' -1 ',
        sortOrder: ' 2 ',
        imageUrl: ' https://cdn.example.com/sc.png ',
      }),
    )
    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      name: '抢先体验券',
      description: '兑换体验',
      price_sc: 100,
      stock: -1,
      enabled: true,
      sort_order: 2,
      image_url: 'https://cdn.example.com/sc.png',
      medal_code: '',
    })
  })

  it('accepts empty description and image and stock 0 for sold out', () => {
    const result = validateSCShopItemForm(
      validItemForm({ description: '   ', stock: '0', imageUrl: '  ', sortOrder: '0' }),
    )
    expect(result.errors).toEqual({})
    expect(result.payload).toMatchObject({
      description: '',
      image_url: '',
      stock: 0,
      sort_order: 0,
    })
  })

  it('rejects an empty or oversized name', () => {
    expect(validateSCShopItemForm(validItemForm({ name: '   ' })).errors.name).toBe(
      itemValidation.nameRequired,
    )
    expect(
      validateSCShopItemForm(validItemForm({ name: '字'.repeat(101) })).errors.name,
    ).toBe(itemValidation.nameTooLong)
  })

  it('rejects an oversized description', () => {
    expect(
      validateSCShopItemForm(validItemForm({ description: '述'.repeat(501) })).errors
        .description,
    ).toBe(itemValidation.descriptionTooLong)
  })

  it.each(['0', '-1', '1.5', 'abc', '1000000000001'])(
    'rejects invalid price %s',
    (price) => {
      const result = validateSCShopItemForm(validItemForm({ price }))
      expect(result.payload).toBeNull()
      expect(result.errors.price).toBe(itemValidation.priceInvalid)
    },
  )

  it.each(['-2', '1.5', 'abc', '1000000001'])(
    'rejects invalid stock %s',
    (stock) => {
      const result = validateSCShopItemForm(validItemForm({ stock }))
      expect(result.payload).toBeNull()
      expect(result.errors.stock).toBe(itemValidation.stockInvalid)
    },
  )

  it.each(['-1', '1.5', 'abc', '1000001'])(
    'rejects invalid sort order %s',
    (sortOrder) => {
      const result = validateSCShopItemForm(validItemForm({ sortOrder }))
      expect(result.payload).toBeNull()
      expect(result.errors.sortOrder).toBe(itemValidation.sortOrderInvalid)
    },
  )

  it.each(['javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.example/a.png'])(
    'rejects unsafe image URL %s',
    (imageUrl) => {
      const result = validateSCShopItemForm(validItemForm({ imageUrl }))
      expect(result.payload).toBeNull()
      expect(result.errors.imageUrl).toBe(itemValidation.imageUrlInvalid)
    },
  )

  it('rejects an image URL longer than 500 characters', () => {
    const imageUrl = `https://example.com/${'a'.repeat(500)}`
    const result = validateSCShopItemForm(validItemForm({ imageUrl }))
    expect(result.payload).toBeNull()
    expect(result.errors.imageUrl).toBe(itemValidation.imageUrlTooLong)
  })
})

describe('review reward config form', () => {
  it('maps stored integers to input strings', () => {
    expect(
      reviewRewardConfigFormFromConfig({
        daily_reviews_per_channel: 3,
        sc_review_reward: 50,
      }),
    ).toEqual({ daily: '3', reward: '50' })
  })

  it('parses valid 0..1000000 integers and treats 0/0 as disabled', () => {
    expect(validateReviewRewardConfigForm({ daily: ' 0 ', reward: '0' })).toEqual({
      payload: { daily_reviews_per_channel: 0, sc_review_reward: 0 },
      errors: {},
    })
    expect(validateReviewRewardConfigForm({ daily: '3', reward: '50' })).toEqual({
      payload: { daily_reviews_per_channel: 3, sc_review_reward: 50 },
      errors: {},
    })
  })

  it.each(['', '-1', '1.5', 'abc', '1000001'])(
    'rejects invalid daily count %s',
    (daily) => {
      expect(validateReviewRewardConfigForm({ daily, reward: '10' }).errors.daily).toBe(
        configValidation.dailyInvalid,
      )
    },
  )

  it.each(['', '-1', '1.5', 'abc', '1000001'])(
    'rejects invalid reward amount %s',
    (reward) => {
      const result = validateReviewRewardConfigForm({ daily: '1', reward })
      expect(result.payload).toBeNull()
      expect(result.errors.reward).toBe(configValidation.rewardInvalid)
    },
  )
})

describe('SC adjustment form', () => {
  it('builds a signed integer payload and trims the reason', () => {
    expect(
      validateSCAdjustForm({ userId: ' 7 ', delta: '+50', reason: ' 补发 ' }),
    ).toEqual({
      payload: { user_id: 7, delta: 50, reason: '补发' },
      errors: {},
    })
    expect(
      validateSCAdjustForm({ userId: '8', delta: '-30', reason: '扣回' }),
    ).toEqual({
      payload: { user_id: 8, delta: -30, reason: '扣回' },
      errors: {},
    })
    expect(validateSCAdjustForm({ userId: '8', delta: '-30', reason: '   ' })).toEqual({
      payload: { user_id: 8, delta: -30, reason: '' },
      errors: {},
    })
  })

  it.each(['', '0', '-1', '1.5', 'abc'])('rejects invalid user ID %s', (userId) => {
    expect(validateSCAdjustForm({ userId, delta: '10', reason: '' }).errors.userId).toBe(
      adjustValidation.userIdInvalid,
    )
  })

  it.each(['0', '+0', '-0'])('rejects zero delta %s', (delta) => {
    const result = validateSCAdjustForm({ userId: '7', delta, reason: '' })
    expect(result.payload).toBeNull()
    expect(result.errors.delta).toBe(adjustValidation.deltaZero)
  })

  it.each(['', 'abc', '1.5', '1000000000000001', '-1000000000000001'])(
    'rejects out-of-range delta %s',
    (delta) => {
      const result = validateSCAdjustForm({ userId: '7', delta, reason: '' })
      expect(result.payload).toBeNull()
      expect(result.errors.delta).toBe(adjustValidation.deltaInvalid)
    },
  )

  it('rejects a reason longer than 500 characters', () => {
    const result = validateSCAdjustForm({
      userId: '7',
      delta: '10',
      reason: '长'.repeat(501),
    })
    expect(result.payload).toBeNull()
    expect(result.errors.reason).toBe(adjustValidation.reasonTooLong)
  })
})

describe('sc shop item medal binding', () => {
  it('maps the stored medal code into the form and defaults it to empty', () => {
    expect(scShopItemFormFromItem(null).medalCode).toBe('')
    expect(
      scShopItemFormFromItem({
        id: 1,
        name: '老兵勋章',
        description: '',
        price_sc: 10,
        stock: -1,
        enabled: true,
        sort_order: 0,
        image_url: '',
        medal_code: 'veteran',
      }).medalCode,
    ).toBe('veteran')
  })

  it('sends a trimmed lower-case medal code and rejects an over-long one', () => {
    const ok = validateSCShopItemForm(validItemForm({ medalCode: '  Veteran ' }))
    expect(ok.payload?.medal_code).toBe('veteran')

    const cleared = validateSCShopItemForm(validItemForm({ medalCode: '   ' }))
    expect(cleared.payload?.medal_code).toBe('')

    const tooLong = validateSCShopItemForm(
      validItemForm({ medalCode: 'a'.repeat(SC_SHOP_MEDAL_CODE_RUNES + 1) }),
    )
    expect(tooLong.payload).toBeNull()
    expect(tooLong.errors.medalCode).toBe(itemValidation.medalCodeTooLong)
  })
})
