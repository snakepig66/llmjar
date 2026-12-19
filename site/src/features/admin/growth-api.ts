/**
 * 运营后台 · 成长等级配置 API、表单模型与校验。
 *
 * 后端契约（controller/growth.go、model/growth.go）：
 *  - GET  /api/growth/tiers（UserAuth；管理员页复用 features/growth 的查询）
 *         -> { tiers: [{ level, name, min_growth, benefits }] }
 *  - PUT  /api/growth/tiers（RootAuth）body { tiers: [...] }，成功返回保存后的
 *         { tiers: [...] }；事务内整体替换。
 *
 * 校验对齐后端（全部在前端先校验一遍，后端仍是最终权威）：
 *  - 档数 1..20；
 *  - level 1..99、唯一且随档位严格升序；
 *  - min_growth 0..1000000000000、第一档必须为 0、后续严格递增；
 *  - name trim 后 1..50 个 Unicode 字符；benefits trim 后 ≤500（可空）。
 */

import { copy } from '@/copy'
import { api } from '@/lib/api'
import { runeLength } from '@/features/direct-ip/validation'
import { normalizeTierList } from '@/features/growth/api'
import {
  GROWTH_MAX_BENEFITS_RUNES,
  GROWTH_MAX_LEVEL,
  GROWTH_MAX_MIN_GROWTH,
  GROWTH_MAX_NAME_RUNES,
  GROWTH_MAX_TIERS,
  GROWTH_MIN_LEVEL,
  type GrowthTier,
  type GrowthTiersPayload,
} from '@/features/growth/types'

const validation = copy.pages.adminGrowth.validation
const INTEGER_RE = /^\d+$/

export interface GrowthTierRowForm {
  level: string
  name: string
  minGrowth: string
  benefits: string
}

export type GrowthTierRowField = keyof GrowthTierRowForm

export type GrowthTierRowErrors = Partial<Record<GrowthTierRowField, string>>

export interface GrowthTiersFormState {
  rows: GrowthTierRowForm[]
}

export interface GrowthTiersFieldErrors {
  /** 与具体档位无关的错误（例如档位数量超出 1..20）。 */
  general?: string
  /** 与 form.rows 下标一一对应的字段错误。 */
  rows: GrowthTierRowErrors[]
}

export interface GrowthTiersValidation {
  payload: GrowthTiersPayload | null
  errors: GrowthTiersFieldErrors
}

/** 后端 tiers -> 可编辑表单。数字字段以字符串编辑，保存时再严格解析。 */
export function growthTiersFormFromTiers(tiers: GrowthTier[]): GrowthTiersFormState {
  return {
    rows: tiers.map((tier) => ({
      level: String(tier.level),
      name: tier.name,
      minGrowth: String(tier.min_growth),
      benefits: tier.benefits,
    })),
  }
}

/** 只用于判断服务端配置是否变化；任何档位字段变化都重置表单基线。 */
export function growthTiersSignature(tiers: GrowthTier[]): string {
  return JSON.stringify(
    tiers.map((tier) => [tier.level, tier.name, tier.min_growth, tier.benefits]),
  )
}

/**
 * 新增一档的默认值：第一档为 Lv.1 且所需成长值预填 0；后续档位等级取已有
 * 最大等级 + 1（不超过 99），名称预填 Lv.{level}，所需成长值留空由运营填写。
 */
export function newGrowthTierRow(rows: GrowthTierRowForm[]): GrowthTierRowForm {
  if (rows.length === 0) {
    return { level: '1', name: 'Lv.1', minGrowth: '0', benefits: '' }
  }
  const parsedLevels = rows
    .map((row) => row.level.trim())
    .filter((value) => INTEGER_RE.test(value))
    .map((value) => Number(value))
    .filter(
      (value) =>
        Number.isSafeInteger(value) &&
        value >= GROWTH_MIN_LEVEL &&
        value <= GROWTH_MAX_LEVEL,
    )
  const lastLevel = parsedLevels.length > 0 ? Math.max(...parsedLevels) : rows.length
  const level = Math.min(GROWTH_MAX_LEVEL, lastLevel + 1)
  return { level: String(level), name: `Lv.${level}`, minGrowth: '', benefits: '' }
}

/**
 * 校验并生成 PUT payload。返回的 errors.rows 与输入行一一对应（未通过校验的
 * 行保留空对象），便于组件按行展示字段错误。
 */
export function validateGrowthTiersForm(
  form: GrowthTiersFormState,
): GrowthTiersValidation {
  const rows = form.rows
  const rowErrors: GrowthTierRowErrors[] = rows.map(() => ({}))

  if (rows.length < 1 || rows.length > GROWTH_MAX_TIERS) {
    return {
      payload: null,
      errors: { general: validation.tierCount, rows: rowErrors },
    }
  }

  const payloadRows: GrowthTier[] = []
  const seenLevels = new Set<number>()
  let previousLevel: number | null = null
  let previousMinGrowth: number | null = null
  let hasError = false

  rows.forEach((row, index) => {
    const errors = rowErrors[index] as GrowthTierRowErrors

    const levelText = row.level.trim()
    let level: number | null = null
    if (!INTEGER_RE.test(levelText)) {
      errors.level = validation.levelFormat
    } else {
      const parsed = Number(levelText)
      if (
        !Number.isSafeInteger(parsed) ||
        parsed < GROWTH_MIN_LEVEL ||
        parsed > GROWTH_MAX_LEVEL
      ) {
        errors.level = validation.levelFormat
      } else {
        level = parsed
      }
    }
    if (level !== null) {
      if (seenLevels.has(level)) {
        errors.level = validation.levelDuplicate(level)
      } else if (previousLevel !== null && level < previousLevel) {
        errors.level = validation.levelOrder
      }
      seenLevels.add(level)
      previousLevel = level
    }

    const minGrowthText = row.minGrowth.trim()
    let minGrowth: number | null = null
    if (!INTEGER_RE.test(minGrowthText)) {
      errors.minGrowth = validation.minGrowthFormat
    } else {
      const parsed = Number(minGrowthText)
      if (
        !Number.isSafeInteger(parsed) ||
        parsed < 0 ||
        parsed > GROWTH_MAX_MIN_GROWTH
      ) {
        errors.minGrowth = validation.minGrowthFormat
      } else {
        minGrowth = parsed
      }
    }
    if (minGrowth !== null) {
      if (index === 0) {
        if (minGrowth !== 0) errors.minGrowth = validation.minGrowthFirst
      } else if (previousMinGrowth !== null && minGrowth <= previousMinGrowth) {
        errors.minGrowth = validation.minGrowthOrder
      }
      previousMinGrowth = minGrowth
    }

    const name = row.name.trim()
    if (name === '') {
      errors.name = validation.nameRequired
    } else if (runeLength(name) > GROWTH_MAX_NAME_RUNES) {
      errors.name = validation.nameTooLong
    }

    const benefits = row.benefits.trim()
    if (runeLength(benefits) > GROWTH_MAX_BENEFITS_RUNES) {
      errors.benefits = validation.benefitsTooLong
    }

    if (Object.keys(errors).length === 0 && level !== null && minGrowth !== null) {
      payloadRows.push({ level, name, min_growth: minGrowth, benefits })
    } else {
      hasError = true
    }
  })

  if (hasError) return { payload: null, errors: { rows: rowErrors } }
  return { payload: { tiers: payloadRows }, errors: { rows: rowErrors } }
}

/** 保存成长等级配置：PUT /api/growth/tiers，返回保存后的完整 tiers（已升序）。 */
export async function saveAdminGrowthTiers(
  payload: GrowthTiersPayload,
): Promise<GrowthTier[]> {
  return normalizeTierList(await api.put('/growth/tiers', payload))
}
