import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import {
  GROWTH_MAX_FREE_WINDOW_HOURS,
  GROWTH_MAX_FREE_WINDOW_MODELS,
  GROWTH_MAX_ADJUSTMENT,
  GROWTH_MAX_ADJUST_REASON_RUNES,
  GROWTH_MAX_MIN_GROWTH,
  GROWTH_MAX_TIERS,
  type GrowthTier,
} from '@/features/growth/types'

import {
  growthFreeWindowFormFromConfig,
  growthFreeWindowSignature,
  parseFreeWindowModels,
  growthMedalsFormFromRows,
  growthMedalsSignature,
  growthTiersFormFromTiers,
  growthTiersSignature,
  newGrowthMedalRow,
  newGrowthTierRow,
  validateGrowthAdjustForm,
  validateGrowthFreeWindowForm,
  validateGrowthMedalsForm,
  validateGrowthTiersForm,
  type GrowthAdjustForm,
  type GrowthMedalRowForm,
  type GrowthTierRowForm,
} from '../growth-api'

const validation = copy.pages.adminGrowth.validation

function row(overrides: Partial<GrowthTierRowForm> = {}): GrowthTierRowForm {
  return {
    level: '1',
    name: 'Lv.1',
    minGrowth: '0',
    benefits: '',
    ...overrides,
  }
}

function rowsFrom(levels: string[], minGrowths: string[]): GrowthTierRowForm[] {
  return levels.map((level, index) =>
    row({
      level,
      name: `Lv.${level}`,
      minGrowth: minGrowths[index] ?? '0',
    }),
  )
}

describe('growth tier form mapping', () => {
  it('maps API tiers into string form rows and preserves benefits', () => {
    const tiers: GrowthTier[] = [
      { level: 1, name: 'Lv.1', min_growth: 0, benefits: '' },
      { level: 3, name: '青铜会员', min_growth: 500, benefits: '专属客服\n优先接入' },
    ]
    expect(growthTiersFormFromTiers(tiers)).toEqual({
      rows: [
        { level: '1', name: 'Lv.1', minGrowth: '0', benefits: '' },
        { level: '3', name: '青铜会员', minGrowth: '500', benefits: '专属客服\n优先接入' },
      ],
    })
  })

  it('changes the signature when any tier field changes', () => {
    const base: GrowthTier[] = [{ level: 1, name: 'Lv.1', min_growth: 0, benefits: '' }]
    const signature = growthTiersSignature(base)
    expect(growthTiersSignature([{ ...base[0]!, benefits: 'x' }])).not.toBe(signature)
    expect(growthTiersSignature([{ ...base[0]!, min_growth: 100 }])).not.toBe(signature)
    expect(growthTiersSignature([...base])).toBe(signature)
  })

  it('adds the first tier at level 1 with min growth 0 and later tiers at the next level', () => {
    expect(newGrowthTierRow([])).toEqual({
      level: '1',
      name: 'Lv.1',
      minGrowth: '0',
      benefits: '',
    })
    expect(
      newGrowthTierRow([
        row({ level: '1', name: 'Lv.1' }),
        row({ level: '3', name: '青铜会员', minGrowth: '500' }),
      ]),
    ).toEqual({ level: '4', name: 'Lv.4', minGrowth: '', benefits: '' })
    // 等级不会超过 99；超出上限时由校验报重复/升序错误。
    expect(
      newGrowthTierRow([row({ level: '99', name: 'Lv.99', minGrowth: '100' })]).level,
    ).toBe('99')
  })
})

describe('growth tier form validation', () => {
  it('trims text fields and converts numeric fields into the PUT payload', () => {
    const result = validateGrowthTiersForm({
      rows: [
        row({ level: ' 1 ', name: '  青铜会员  ', minGrowth: ' 0 ', benefits: '  专属客服  ' }),
        row({ level: '2', name: 'Lv.2', minGrowth: '100', benefits: '' }),
      ],
    })
    expect(result.payload).toEqual({
      tiers: [
        { level: 1, name: '青铜会员', min_growth: 0, benefits: '专属客服' },
        { level: 2, name: 'Lv.2', min_growth: 100, benefits: '' },
      ],
    })
    expect(result.errors).toEqual({ rows: [{}, {}] })
  })

  it('rejects an empty tier list and more than 20 tiers with a general error', () => {
    const empty = validateGrowthTiersForm({ rows: [] })
    expect(empty.payload).toBeNull()
    expect(empty.errors.general).toBe(validation.tierCount)
    expect(empty.errors.rows).toEqual([])

    const tooMany = validateGrowthTiersForm({
      rows: Array.from({ length: GROWTH_MAX_TIERS + 1 }, (_, index) =>
        row({
          level: String(index + 1),
          name: `Lv.${index + 1}`,
          minGrowth: String(index * 100),
        }),
      ),
    })
    expect(tooMany.payload).toBeNull()
    expect(tooMany.errors.general).toBe(validation.tierCount)
  })

  it('accepts exactly 20 tiers with strictly increasing levels and min growth', () => {
    const rows = Array.from({ length: GROWTH_MAX_TIERS }, (_, index) =>
      row({
        level: String(index + 1),
        name: `Lv.${index + 1}`,
        minGrowth: String(index * 100),
      }),
    )
    const result = validateGrowthTiersForm({ rows })
    expect(result.errors).toEqual({ rows: rows.map(() => ({})) })
    expect(result.payload?.tiers).toHaveLength(GROWTH_MAX_TIERS)
    expect(result.payload?.tiers.at(-1)).toEqual({
      level: 20,
      name: 'Lv.20',
      min_growth: 1900,
      benefits: '',
    })
  })

  it('rejects level values outside 1..99 and non-integers', () => {
    for (const level of ['0', '100', 'abc', '1.5', '', '-1']) {
      const result = validateGrowthTiersForm({ rows: [row({ level })] })
      expect(result.payload).toBeNull()
      expect(result.errors.rows[0]?.level).toBe(validation.levelFormat)
    }
  })

  it('rejects duplicate levels and out-of-order levels', () => {
    const duplicate = validateGrowthTiersForm({
      rows: rowsFrom(['1', '1'], ['0', '100']),
    })
    expect(duplicate.payload).toBeNull()
    expect(duplicate.errors.rows[1]?.level).toBe(validation.levelDuplicate(1))

    const nonAdjacentDuplicate = validateGrowthTiersForm({
      rows: rowsFrom(['1', '2', '1'], ['0', '100', '200']),
    })
    expect(nonAdjacentDuplicate.errors.rows[2]?.level).toBe(validation.levelDuplicate(1))

    const order = validateGrowthTiersForm({
      rows: rowsFrom(['1', '3', '2'], ['0', '100', '200']),
    })
    expect(order.payload).toBeNull()
    expect(order.errors.rows[1]?.level).toBeUndefined()
    expect(order.errors.rows[2]?.level).toBe(validation.levelOrder)
  })

  it('requires the first tier to start at min growth 0', () => {
    const result = validateGrowthTiersForm({
      rows: rowsFrom(['1', '2'], ['10', '100']),
    })
    expect(result.payload).toBeNull()
    expect(result.errors.rows[0]?.minGrowth).toBe(validation.minGrowthFirst)
    expect(result.errors.rows[1]?.minGrowth).toBeUndefined()
  })

  it('rejects non-integer, negative and out-of-range min growth', () => {
    for (const minGrowth of ['-1', '1.5', 'abc', '1e3', String(GROWTH_MAX_MIN_GROWTH + 1)]) {
      const result = validateGrowthTiersForm({
        rows: rowsFrom(['1'], [minGrowth]),
      })
      expect(result.payload).toBeNull()
      expect(result.errors.rows[0]?.minGrowth).toBe(validation.minGrowthFormat)
    }
  })

  it('accepts min growth up to 1e12 and requires later tiers to strictly increase', () => {
    const max = validateGrowthTiersForm({
      rows: rowsFrom(['1', '2'], ['0', String(GROWTH_MAX_MIN_GROWTH)]),
    })
    expect(max.payload?.tiers[1]?.min_growth).toBe(GROWTH_MAX_MIN_GROWTH)

    const notIncreasing = validateGrowthTiersForm({
      rows: rowsFrom(['1', '2'], ['0', '0']),
    })
    expect(notIncreasing.payload).toBeNull()
    expect(notIncreasing.errors.rows[1]?.minGrowth).toBe(validation.minGrowthOrder)

    const decreasing = validateGrowthTiersForm({
      rows: rowsFrom(['1', '2', '3'], ['0', '500', '400']),
    })
    expect(decreasing.errors.rows[2]?.minGrowth).toBe(validation.minGrowthOrder)
  })

  it('validates name and benefits length by Unicode code points after trimming', () => {
    const blank = validateGrowthTiersForm({ rows: [row({ name: '   ' })] })
    expect(blank.errors.rows[0]?.name).toBe(validation.nameRequired)

    const tooLong = validateGrowthTiersForm({ rows: [row({ name: '😀'.repeat(51) })] })
    expect(tooLong.errors.rows[0]?.name).toBe(validation.nameTooLong)

    const maxName = validateGrowthTiersForm({ rows: [row({ name: '😀'.repeat(50) })] })
    expect(maxName.errors.rows[0]?.name).toBeUndefined()

    const tooLongBenefits = validateGrowthTiersForm({
      rows: [row({ benefits: 'b'.repeat(501) })],
    })
    expect(tooLongBenefits.errors.rows[0]?.benefits).toBe(validation.benefitsTooLong)

    const paddedOk = validateGrowthTiersForm({
      rows: [row({ benefits: ` ${'b'.repeat(500)} ` })],
    })
    expect(paddedOk.errors.rows[0]?.benefits).toBeUndefined()
    expect(paddedOk.payload?.tiers[0]?.benefits).toBe('b'.repeat(500))
  })

  it('reports all row errors at once and blocks the payload', () => {
    const result = validateGrowthTiersForm({
      rows: [
        row({
          level: '100',
          name: '',
          minGrowth: 'x',
          benefits: 'b'.repeat(501),
        }),
        row({ level: '2', name: 'Lv.2', minGrowth: '100' }),
      ],
    })
    expect(result.payload).toBeNull()
    expect(result.errors.rows).toHaveLength(2)
    expect(result.errors.rows[0]).toEqual({
      level: validation.levelFormat,
      name: validation.nameRequired,
      minGrowth: validation.minGrowthFormat,
      benefits: validation.benefitsTooLong,
    })
    expect(result.errors.rows[1]).toEqual({})
  })
})

describe('growth adjustment form validation', () => {
  const adjustCopy = copy.pages.adminGrowth.adjust

  function form(overrides: Partial<GrowthAdjustForm> = {}): GrowthAdjustForm {
    return { userId: '42', delta: '100', reason: '活动补发', ...overrides }
  }

  it('trims the fields and builds the adjustment payload', () => {
    const result = validateGrowthAdjustForm(
      form({ userId: ' 42 ', delta: ' -250 ', reason: '  误发回收  ' }),
    )
    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      user_id: 42,
      delta: -250,
      reason: '误发回收',
    })
  })

  it('accepts the bound deltas and an empty reason', () => {
    expect(
      validateGrowthAdjustForm(form({ delta: '1000000000000', reason: '' }))
        .payload,
    ).toEqual({ user_id: 42, delta: GROWTH_MAX_ADJUSTMENT, reason: '' })
    expect(
      validateGrowthAdjustForm(form({ delta: '-1000000000000' })).payload,
    ).toEqual({ user_id: 42, delta: -GROWTH_MAX_ADJUSTMENT, reason: '活动补发' })
  })

  it('rejects a missing, non-integer or non-positive user id', () => {
    for (const value of ['', '  ', 'abc', '1.5', '0', '-3']) {
      const result = validateGrowthAdjustForm(form({ userId: value }))
      expect(result.payload).toBeNull()
      expect(result.errors.userId).toBe(adjustCopy.validation.userId)
    }
  })

  it('rejects a zero, fractional or out-of-range delta', () => {
    for (const value of ['', '0', '1.5', 'abc', '+5', '1000000000001', '-1000000000001']) {
      const result = validateGrowthAdjustForm(form({ delta: value }))
      expect(result.payload).toBeNull()
      expect(result.errors.delta).toBe(adjustCopy.validation.delta)
    }
  })

  it('rejects a reason longer than 500 code points after trimming', () => {
    const result = validateGrowthAdjustForm(
      form({ reason: `  ${'好'.repeat(GROWTH_MAX_ADJUST_REASON_RUNES + 1)}  ` }),
    )
    expect(result.payload).toBeNull()
    expect(result.errors.reason).toBe(adjustCopy.validation.reasonTooLong)
  })

  it('reports every invalid field at once', () => {
    const result = validateGrowthAdjustForm({
      userId: 'x',
      delta: '0',
      reason: '好'.repeat(GROWTH_MAX_ADJUST_REASON_RUNES + 1),
    })
    expect(result.payload).toBeNull()
    expect(result.errors).toEqual({
      userId: adjustCopy.validation.userId,
      delta: adjustCopy.validation.delta,
      reason: adjustCopy.validation.reasonTooLong,
    })
  })
})

describe('growth medal form validation', () => {
  const medalCopy = copy.pages.adminGrowth.medals

  function medalRow(overrides: Partial<GrowthMedalRowForm> = {}): GrowthMedalRowForm {
    return {
      code: 'starter',
      name: '启程',
      description: '首笔充值',
      icon: '🌱',
      minGrowth: '0',
      sort: '10',
      enabled: true,
      ...overrides,
    }
  }

  it('maps the API rows into editable form rows and keeps enabled state', () => {
    const form = growthMedalsFormFromRows([
      { code: 'a', name: 'A', description: '', icon: '', min_growth: 100, sort: 20, enabled: false },
    ])
    expect(form.rows).toEqual([
      { code: 'a', name: 'A', description: '', icon: '', minGrowth: '100', sort: '20', enabled: false },
    ])
    expect(
      growthMedalsSignature([
        { code: 'a', name: 'A', description: '', icon: '', min_growth: 100, sort: 20, enabled: false },
      ]),
    ).not.toBe(
      growthMedalsSignature([
        { code: 'a', name: 'A', description: '', icon: '', min_growth: 100, sort: 20, enabled: true },
      ]),
    )
  })

  it('trims the fields, lower-cases the code and builds the payload', () => {
    const result = validateGrowthMedalsForm({
      rows: [medalRow({ code: ' Starter ', name: ' 启程 ', description: ' 首笔 ', icon: ' 🌱 ' })],
    })
    expect(result.errors).toEqual({ rows: [{}] })
    expect(result.payload).toEqual({
      medals: [
        { code: 'starter', name: '启程', description: '首笔', icon: '🌱', min_growth: 0, sort: 10, enabled: true },
      ],
    })
  })

  it('accepts an empty list and rejects more than 50 medals', () => {
    expect(validateGrowthMedalsForm({ rows: [] }).payload).toEqual({ medals: [] })
    const rows = Array.from({ length: 51 }, (_, index) =>
      medalRow({ code: `m${index}` }),
    )
    const result = validateGrowthMedalsForm({ rows })
    expect(result.payload).toBeNull()
    expect(result.errors.general).toBe(medalCopy.validation.count)
  })

  it('rejects blank, malformed and duplicate codes', () => {
    const blank = validateGrowthMedalsForm({ rows: [medalRow({ code: '   ' })] })
    expect(blank.errors.rows[0]?.code).toBe(medalCopy.validation.codeFormat)

    const malformed = validateGrowthMedalsForm({ rows: [medalRow({ code: 'bad code' })] })
    expect(malformed.errors.rows[0]?.code).toBe(medalCopy.validation.codeSlug)

    const duplicate = validateGrowthMedalsForm({
      rows: [medalRow({ code: 'same' }), medalRow({ code: 'SAME' })],
    })
    expect(duplicate.errors.rows[1]?.code).toBe(medalCopy.validation.codeDuplicate)
  })

  it('validates the name, description, icon, growth threshold and sort', () => {
    const result = validateGrowthMedalsForm({
      rows: [
        medalRow({ name: '  ' }),
        medalRow({
          code: 'long',
          name: '长'.repeat(51),
          description: 'd'.repeat(201),
          icon: 'i'.repeat(17),
          minGrowth: '-1',
          sort: '10001',
        }),
      ],
    })
    expect(result.payload).toBeNull()
    expect(result.errors.rows[0]?.name).toBe(medalCopy.validation.nameRequired)
    expect(result.errors.rows[1]?.name).toBe(medalCopy.validation.nameTooLong)
    expect(result.errors.rows[1]?.description).toBe(medalCopy.validation.descriptionTooLong)
    expect(result.errors.rows[1]?.icon).toBe(medalCopy.validation.iconTooLong)
    expect(result.errors.rows[1]?.minGrowth).toBe(medalCopy.validation.minGrowthFormat)
    expect(result.errors.rows[1]?.sort).toBe(medalCopy.validation.sortFormat)
  })

  it('appends a new row after the highest sort value', () => {
    const next = newGrowthMedalRow([
      medalRow({ code: 'a', sort: '10' }),
      medalRow({ code: 'b', sort: '40' }),
    ])
    expect(next.sort).toBe('50')
    expect(next.enabled).toBe(true)
    expect(next.code).toBe('')
  })
})

describe('free window configuration form', () => {
  const windowCopy = copy.pages.adminGrowth.freeWindow
  const config = {
    enabled: true,
    hours: 5,
    min_tier_level: 0,
    models: ['gpt-4o-mini', 'deepseek-chat'],
    renew_price_sc_per_hour: 10,
    renew_max_hours: 24,
  }

  it('maps the stored configuration into the editable form', () => {
    expect(growthFreeWindowFormFromConfig(config)).toEqual({
      enabled: true,
      hours: '5',
      minTier: '0',
      models: 'gpt-4o-mini\ndeepseek-chat',
      renewPrice: '10',
      renewMaxHours: '24',
    })
    expect(growthFreeWindowSignature(config)).toBe(
      growthFreeWindowSignature({ ...config, models: [...config.models] }),
    )
    expect(growthFreeWindowSignature(config)).not.toBe(
      growthFreeWindowSignature({ ...config, hours: 6 }),
    )
  })

  it('splits, trims and de-duplicates the model list', () => {
    expect(parseFreeWindowModels(' a \n b , a ，c、\n\n')).toEqual(['a', 'b', 'c'])
    expect(parseFreeWindowModels('')).toEqual([])
    expect(
      parseFreeWindowModels(Array.from({ length: 120 }, (_, i) => `m${i}`).join('\n')),
    ).toHaveLength(GROWTH_MAX_FREE_WINDOW_MODELS)
  })

  it('accepts a valid configuration and normalizes the model list', () => {
    const result = validateGrowthFreeWindowForm({
      enabled: true,
      hours: '8',
      minTier: '2',
      models: 'gpt-4o-mini\n gpt-4o-mini \ndeepseek-chat',
      renewPrice: '12',
      renewMaxHours: '6',
    })
    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      enabled: true,
      hours: 8,
      min_tier_level: 2,
      models: ['gpt-4o-mini', 'deepseek-chat'],
      renew_price_sc_per_hour: 12,
      renew_max_hours: 6,
    })
  })

  it('rejects out-of-range hours and tiers', () => {
    for (const hours of ['0', String(GROWTH_MAX_FREE_WINDOW_HOURS + 1), '1.5', 'abc', '']) {
      const result = validateGrowthFreeWindowForm({
        enabled: false,
        hours,
        minTier: '0',
        models: 'm',
        renewPrice: '10',
        renewMaxHours: '24',
      })
      expect(result.payload).toBeNull()
      expect(result.errors.hours).toBe(windowCopy.validation.hours)
    }
    for (const minTier of ['-1', '100', 'x', '']) {
      const result = validateGrowthFreeWindowForm({
        enabled: false,
        hours: '5',
        minTier,
        models: 'm',
        renewPrice: '10',
        renewMaxHours: '24',
      })
      expect(result.payload).toBeNull()
      expect(result.errors.minTier).toBe(windowCopy.validation.minTier)
    }
  })

  it('requires models only while the window is enabled', () => {
    const enabledEmpty = validateGrowthFreeWindowForm({
      enabled: true,
      hours: '5',
      minTier: '0',
      models: '  \n ',
      renewPrice: '0',
      renewMaxHours: '24',
    })
    expect(enabledEmpty.payload).toBeNull()
    expect(enabledEmpty.errors.models).toBe(windowCopy.validation.modelsRequired)

    const disabledEmpty = validateGrowthFreeWindowForm({
      enabled: false,
      hours: '5',
      minTier: '0',
      models: '',
      renewPrice: '0',
      renewMaxHours: '24',
    })
    expect(disabledEmpty.errors).toEqual({})
    expect(disabledEmpty.payload).toEqual({
      enabled: false,
      hours: 5,
      min_tier_level: 0,
      models: [],
      renew_price_sc_per_hour: 0,
      renew_max_hours: 24,
    })
  })
})
