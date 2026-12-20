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

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import { runeLength } from '@/features/direct-ip/validation'
import {
  GROWTH_QUERY_PREFIX,
  normalizeFreeWindowConfig,
  normalizeGrowthAdjustmentResult,
  normalizeTierList,
} from '@/features/growth/api'
import {
  GROWTH_MAX_ADJUSTMENT,
  GROWTH_MAX_ADJUST_REASON_RUNES,
  GROWTH_MAX_BENEFITS_RUNES,
  GROWTH_MAX_LEVEL,
  GROWTH_MAX_MEDAL_CODE_RUNES,
  GROWTH_MAX_MEDAL_DESC_RUNES,
  GROWTH_MAX_MEDAL_ICON_RUNES,
  GROWTH_MAX_MEDAL_NAME_RUNES,
  GROWTH_MAX_MEDAL_SORT,
  GROWTH_MAX_FREE_WINDOW_HOURS,
  GROWTH_MAX_FREE_WINDOW_MODELS,
  GROWTH_MAX_MEDALS,
  GROWTH_MAX_MIN_GROWTH,
  GROWTH_MAX_NAME_RUNES,
  GROWTH_MAX_TIERS,
  GROWTH_MIN_LEVEL,
  type FreeWindowConfig,
  type GrowthAdjustmentPayload,
  type GrowthAdjustmentResult,
  type GrowthMedalConfig,
  type GrowthMedalsPayload,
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

const adjustCopy = copy.pages.adminGrowth.adjust
const SIGNED_INTEGER_RE = /^-?\d+$/

export interface GrowthAdjustForm {
  userId: string
  delta: string
  reason: string
}

export type GrowthAdjustField = keyof GrowthAdjustForm

export type GrowthAdjustErrors = Partial<Record<GrowthAdjustField, string>>

export interface GrowthAdjustValidation {
  payload: GrowthAdjustmentPayload | null
  errors: GrowthAdjustErrors
}

/** 空表单：运营从零填写用户 ID、调整值与原因。 */
export function emptyGrowthAdjustForm(): GrowthAdjustForm {
  return { userId: '', delta: '', reason: '' }
}

/** 校验与后端一致：用户 ID 正整数、调整值非零且不超上限、原因 ≤500。 */
export function validateGrowthAdjustForm(
  form: GrowthAdjustForm,
): GrowthAdjustValidation {
  const errors: GrowthAdjustErrors = {}

  const userIdText = form.userId.trim()
  let userId: number | null = null
  if (!INTEGER_RE.test(userIdText)) {
    errors.userId = adjustCopy.validation.userId
  } else {
    const parsed = Number(userIdText)
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      errors.userId = adjustCopy.validation.userId
    } else {
      userId = parsed
    }
  }

  const deltaText = form.delta.trim()
  let delta: number | null = null
  if (!SIGNED_INTEGER_RE.test(deltaText)) {
    errors.delta = adjustCopy.validation.delta
  } else {
    const parsed = Number(deltaText)
    if (
      !Number.isSafeInteger(parsed) ||
      parsed === 0 ||
      Math.abs(parsed) > GROWTH_MAX_ADJUSTMENT
    ) {
      errors.delta = adjustCopy.validation.delta
    } else {
      delta = parsed
    }
  }

  const reason = form.reason.trim()
  if (runeLength(reason) > GROWTH_MAX_ADJUST_REASON_RUNES) {
    errors.reason = adjustCopy.validation.reasonTooLong
  }

  if (userId === null || delta === null || Object.keys(errors).length > 0) {
    return { payload: null, errors }
  }
  return { payload: { user_id: userId, delta, reason }, errors }
}

/** 提交调整：POST /api/growth/adjust，返回该用户调整后的成长值总量。 */
export async function submitAdminGrowthAdjust(
  payload: GrowthAdjustmentPayload,
): Promise<GrowthAdjustmentResult> {
  return normalizeGrowthAdjustmentResult(await api.post('/growth/adjust', payload))
}

const medalsCopy = copy.pages.adminGrowth.medals

export interface GrowthMedalRowForm {
  code: string
  name: string
  description: string
  icon: string
  minGrowth: string
  sort: string
  enabled: boolean
}

export type GrowthMedalRowField = Exclude<keyof GrowthMedalRowForm, 'enabled'>

export type GrowthMedalRowErrors = Partial<Record<GrowthMedalRowField, string>>

export interface GrowthMedalsFormState {
  rows: GrowthMedalRowForm[]
}

export interface GrowthMedalsFieldErrors {
  /** 与具体勋章无关的错误（例如数量上限）。 */
  general?: string
  /** 与 form.rows 下标一一对应的字段错误。 */
  rows: GrowthMedalRowErrors[]
}

export interface GrowthMedalsValidation {
  payload: GrowthMedalsPayload | null
  errors: GrowthMedalsFieldErrors
}

const MEDAL_CODE_RE = /^[a-z0-9][a-z0-9_-]*$/

/** 后端勋章配置 -> 可编辑表单；数字字段以字符串编辑，保存时严格解析。 */
export function growthMedalsFormFromRows(
  medals: GrowthMedalConfig[],
): GrowthMedalsFormState {
  return {
    rows: medals.map((medal) => ({
      code: medal.code,
      name: medal.name,
      description: medal.description,
      icon: medal.icon,
      minGrowth: String(medal.min_growth),
      sort: String(medal.sort),
      enabled: medal.enabled,
    })),
  }
}

/** 只用于判断服务端配置是否变化；任一字段变化都重置表单基线。 */
export function growthMedalsSignature(medals: GrowthMedalConfig[]): string {
  return JSON.stringify(
    medals.map((medal) => [
      medal.code,
      medal.name,
      medal.description,
      medal.icon,
      medal.min_growth,
      medal.sort,
      medal.enabled,
    ]),
  )
}

/** 新增一枚勋章的默认值：顺序接在最后一枚之后，门槛与文案留空由运营填写。 */
export function newGrowthMedalRow(rows: GrowthMedalRowForm[]): GrowthMedalRowForm {
  let nextSort = 0
  for (const row of rows) {
    const parsed = Number(row.sort.trim())
    if (Number.isSafeInteger(parsed) && parsed >= nextSort) nextSort = parsed + 10
  }
  return {
    code: '',
    name: '',
    description: '',
    icon: '',
    minGrowth: '0',
    sort: String(Math.min(GROWTH_MAX_MEDAL_SORT, nextSort)),
    enabled: true,
  }
}

/** 校验并生成 PUT payload，与后端校验规则一致。 */
export function validateGrowthMedalsForm(
  form: GrowthMedalsFormState,
): GrowthMedalsValidation {
  const rows = form.rows
  const rowErrors: GrowthMedalRowErrors[] = rows.map(() => ({}))
  if (rows.length > GROWTH_MAX_MEDALS) {
    return { payload: null, errors: { general: medalsCopy.validation.count, rows: rowErrors } }
  }
  const payloadRows: GrowthMedalConfig[] = []
  const seenCodes = new Set<string>()
  let hasError = false

  rows.forEach((row, index) => {
    const errors = rowErrors[index] as GrowthMedalRowErrors
    const code = row.code.trim().toLowerCase()
    if (runeLength(code) < 1 || runeLength(code) > GROWTH_MAX_MEDAL_CODE_RUNES) {
      errors.code = medalsCopy.validation.codeFormat
    } else if (!MEDAL_CODE_RE.test(code)) {
      errors.code = medalsCopy.validation.codeSlug
    } else if (seenCodes.has(code)) {
      errors.code = medalsCopy.validation.codeDuplicate
    }
    seenCodes.add(code)

    const name = row.name.trim()
    if (name === '') {
      errors.name = medalsCopy.validation.nameRequired
    } else if (runeLength(name) > GROWTH_MAX_MEDAL_NAME_RUNES) {
      errors.name = medalsCopy.validation.nameTooLong
    }

    const description = row.description.trim()
    if (runeLength(description) > GROWTH_MAX_MEDAL_DESC_RUNES) {
      errors.description = medalsCopy.validation.descriptionTooLong
    }

    const icon = row.icon.trim()
    if (runeLength(icon) > GROWTH_MAX_MEDAL_ICON_RUNES) {
      errors.icon = medalsCopy.validation.iconTooLong
    }

    const minGrowthText = row.minGrowth.trim()
    let minGrowth: number | null = null
    if (INTEGER_RE.test(minGrowthText)) {
      const parsed = Number(minGrowthText)
      if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= GROWTH_MAX_MIN_GROWTH) {
        minGrowth = parsed
      }
    }
    if (minGrowth === null) errors.minGrowth = medalsCopy.validation.minGrowthFormat

    const sortText = row.sort.trim()
    let sort: number | null = null
    if (INTEGER_RE.test(sortText)) {
      const parsed = Number(sortText)
      if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= GROWTH_MAX_MEDAL_SORT) {
        sort = parsed
      }
    }
    if (sort === null) errors.sort = medalsCopy.validation.sortFormat

    if (Object.keys(errors).length > 0 || minGrowth === null || sort === null) {
      hasError = true
      return
    }
    payloadRows.push({
      code,
      name,
      description,
      icon,
      min_growth: minGrowth,
      sort,
      enabled: row.enabled,
    })
  })

  if (hasError) return { payload: null, errors: { rows: rowErrors } }
  return { payload: { medals: payloadRows }, errors: { rows: rowErrors } }
}

function normalizeMedalConfigList(raw: unknown): GrowthMedalConfig[] {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(record.medals)
      ? record.medals
      : []
  return list.map((entry) => {
    const row = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {}
    return {
      code: String(row.code ?? ''),
      name: String(row.name ?? ''),
      description: String(row.description ?? ''),
      icon: String(row.icon ?? ''),
      min_growth: Number(row.min_growth ?? 0) || 0,
      sort: Number(row.sort ?? 0) || 0,
      enabled: row.enabled === true,
    }
  })
}

export const growthMedalsQuery = () =>
  queryOptions({
    queryKey: [...GROWTH_QUERY_PREFIX, 'medals', 'config'],
    queryFn: async (): Promise<GrowthMedalConfig[]> =>
      normalizeMedalConfigList(await api.get('/growth/medals')),
    staleTime: 10_000,
  })

/** 保存勋章配置：PUT /api/growth/medals，返回保存后的完整列表。 */
export async function saveAdminGrowthMedals(
  payload: GrowthMedalsPayload,
): Promise<GrowthMedalConfig[]> {
  return normalizeMedalConfigList(await api.put('/growth/medals', payload))
}

const freeWindowCopy = copy.pages.adminGrowth.freeWindow

export interface GrowthFreeWindowForm {
  enabled: boolean
  hours: string
  minTier: string
  /** 每行一个模型；保存时去空白、去空行、去重。 */
  models: string
  renewPrice: string
  renewMaxHours: string
}

export type GrowthFreeWindowField = keyof GrowthFreeWindowForm

export type GrowthFreeWindowErrors = Partial<Record<GrowthFreeWindowField, string>>

/** 续期单价上限与后端一致（1e12）。 */
export const GROWTH_MAX_FREE_WINDOW_RENEW_PRICE_SC = 1_000_000_000_000

export interface GrowthFreeWindowValidation {
  payload: FreeWindowConfig | null
  errors: GrowthFreeWindowErrors
}

/** 后端配置 -> 可编辑表单；数字字段以字符串编辑，保存时严格解析。 */
export function growthFreeWindowFormFromConfig(
  config: FreeWindowConfig,
): GrowthFreeWindowForm {
  return {
    enabled: config.enabled,
    hours: String(config.hours),
    minTier: String(config.min_tier_level),
    models: config.models.join('\n'),
    renewPrice: String(config.renew_price_sc_per_hour ?? 0),
    renewMaxHours: String(config.renew_max_hours ?? 24),
  }
}

/** 只用于判断服务端配置是否变化；任一字段变化都重置表单基线。 */
export function growthFreeWindowSignature(config: FreeWindowConfig): string {
  return JSON.stringify([
    config.enabled,
    config.hours,
    config.min_tier_level,
    config.models,
    config.renew_price_sc_per_hour ?? 0,
    config.renew_max_hours ?? 24,
  ])
}

/** 把多行/多逗号分隔的输入拆成去重后的模型清单（保序，最多 100 个）。 */
export function parseFreeWindowModels(raw: string): string[] {
  const models: string[] = []
  const seen = new Set<string>()
  for (const item of raw.split(/[\n,，、]/)) {
    const name = item.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    models.push(name)
    if (models.length >= GROWTH_MAX_FREE_WINDOW_MODELS) break
  }
  return models
}

/** 校验与后端一致：时长 1..168、等级 0..99、开启时至少一个模型、最多 100 个。 */
export function validateGrowthFreeWindowForm(
  form: GrowthFreeWindowForm,
): GrowthFreeWindowValidation {
  const errors: GrowthFreeWindowErrors = {}

  const hoursText = form.hours.trim()
  let hours: number | null = null
  if (!INTEGER_RE.test(hoursText)) {
    errors.hours = freeWindowCopy.validation.hours
  } else {
    const parsed = Number(hoursText)
    if (
      !Number.isSafeInteger(parsed) ||
      parsed < 1 ||
      parsed > GROWTH_MAX_FREE_WINDOW_HOURS
    ) {
      errors.hours = freeWindowCopy.validation.hours
    } else {
      hours = parsed
    }
  }

  const minTierText = form.minTier.trim()
  let minTier: number | null = null
  if (!INTEGER_RE.test(minTierText)) {
    errors.minTier = freeWindowCopy.validation.minTier
  } else {
    const parsed = Number(minTierText)
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > GROWTH_MAX_LEVEL) {
      errors.minTier = freeWindowCopy.validation.minTier
    } else {
      minTier = parsed
    }
  }

  const renewPrice = parseInteger(form.renewPrice, 0, GROWTH_MAX_FREE_WINDOW_RENEW_PRICE_SC)
  if (renewPrice === null) {
    errors.renewPrice = freeWindowCopy.validation.renewPrice
  }
  const renewMaxHours = parseInteger(form.renewMaxHours, 1, GROWTH_MAX_FREE_WINDOW_HOURS)
  if (renewMaxHours === null) {
    errors.renewMaxHours = freeWindowCopy.validation.renewMaxHours
  }

  const models = parseFreeWindowModels(form.models)
  if (form.enabled && models.length === 0) {
    errors.models = freeWindowCopy.validation.modelsRequired
  } else if (models.length > GROWTH_MAX_FREE_WINDOW_MODELS) {
    errors.models = freeWindowCopy.validation.tooManyModels
  }

  if (hours === null || minTier === null || renewPrice === null || renewMaxHours === null || Object.keys(errors).length > 0) {
    return { payload: null, errors }
  }
  return {
    payload: {
      enabled: form.enabled,
      hours,
      min_tier_level: minTier,
      models,
      renew_price_sc_per_hour: renewPrice,
      renew_max_hours: renewMaxHours,
    },
    errors,
  }
}

/** GET /api/growth/free-window：运营配置（option:read）。 */
export const growthFreeWindowQuery = () =>
  queryOptions({
    queryKey: [...GROWTH_QUERY_PREFIX, 'admin', 'free-window'],
    queryFn: async (): Promise<FreeWindowConfig> =>
      normalizeFreeWindowConfig(await api.get('/growth/free-window')),
    staleTime: 10_000,
  })

/** PUT /api/growth/free-window：保存配置，返回保存后的完整配置。 */
export async function saveAdminGrowthFreeWindow(
  payload: FreeWindowConfig,
): Promise<FreeWindowConfig> {
  return normalizeFreeWindowConfig(await api.put('/growth/free-window', payload))
}

/** POST /api/growth/free-window/reset：清除某个用户本周的窗口。 */
export async function resetAdminGrowthFreeWindow(userId: number): Promise<void> {
  await api.post('/growth/free-window/reset', { user_id: userId })
}

const vanityCopy = copy.pages.adminVanity

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
}

function parseInteger(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim()
  if (!INTEGER_RE.test(trimmed)) return null
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return null
  return parsed
}

export const VANITY_PATTERN_CODES = [
  'repdigit',
  'straight',
  'abab',
  'palindrome',
  'repeated',
  'round',
  'plain',
] as const

export interface VanityTierRowForm {
  code: string
  name: string
  patterns: string[]
  minLen: string
  price: string
}

export interface VanityConfigFormState {
  enabled: boolean
  rows: VanityTierRowForm[]
}

export type VanityTierField = 'code' | 'name' | 'patterns' | 'minLen' | 'price'

export type VanityTierRowErrors = Partial<Record<VanityTierField, string>>

export interface VanityConfigFieldErrors {
  general?: string
  rows: VanityTierRowErrors[]
}

export interface VanityConfigValidation {
  payload: VanityConfigPayload | null
  errors: VanityConfigFieldErrors
}

export interface VanityTierPayload {
  code: string
  name: string
  patterns: string[]
  min_len: number
  price_sc: number
}

export interface VanityConfigPayload {
  enabled: boolean
  tiers: VanityTierPayload[]
}

export const VANITY_MIN_LEN = 4
export const VANITY_MAX_LEN = 12
export const VANITY_MAX_TIERS = 12
export const VANITY_MAX_PRICE_SC = 1_000_000_000_000

/** 后端配置 -> 可编辑表单；数字字段以字符串编辑，保存时严格解析。 */
export function vanityConfigFormFromConfig(config: VanityConfigPayload): VanityConfigFormState {
  return {
    enabled: config.enabled,
    rows: config.tiers.map((tier) => ({
      code: tier.code,
      name: tier.name,
      patterns: [...tier.patterns],
      minLen: String(tier.min_len),
      price: String(tier.price_sc),
    })),
  }
}

export function vanityConfigSignature(config: VanityConfigPayload): string {
  return JSON.stringify([config.enabled, config.tiers])
}

export function newVanityTierRow(): VanityTierRowForm {
  return { code: '', name: '', patterns: [], minLen: String(VANITY_MIN_LEN), price: '' }
}

/** 校验与后端一致：≤12 档、code 小写唯一、名称 1–50、规律非空且不重复、
 * min_len 4–12、价格 0–1e12，开启时至少一档有价。 */
export function validateVanityConfigForm(
  form: VanityConfigFormState,
): VanityConfigValidation {
  const validation = vanityCopy.validation
  const rowErrors: VanityTierRowErrors[] = form.rows.map(() => ({}))

  if (form.rows.length > VANITY_MAX_TIERS) {
    return { payload: null, errors: { general: validation.tierCount, rows: rowErrors } }
  }

  const tiers: VanityTierPayload[] = []
  const seenCodes = new Set<string>()
  const seenPatterns = new Set<string>()
  let hasError = false
  let priced = 0

  form.rows.forEach((row, index) => {
    const errors = rowErrors[index] as VanityTierRowErrors
    const code = row.code.trim().toLowerCase()
    if (code === '') errors.code = validation.codeRequired
    else if (code.length > 32) errors.code = validation.codeTooLong
    else if (seenCodes.has(code)) errors.code = validation.codeDuplicate
    seenCodes.add(code)

    const name = row.name.trim()
    if (name === '') errors.name = validation.nameRequired
    else if (name.length > 50) errors.name = validation.nameTooLong

    const patterns = row.patterns.filter((pattern) => pattern.trim() !== '')
    if (patterns.length === 0) {
      errors.patterns = validation.patternsRequired
    } else if (patterns.some((pattern) => seenPatterns.has(pattern))) {
      errors.patterns = validation.patternsDuplicate
    }
    for (const pattern of patterns) seenPatterns.add(pattern)

    const minLen = parseInteger(row.minLen, VANITY_MIN_LEN, VANITY_MAX_LEN)
    if (minLen === null) errors.minLen = validation.minLen

    const price = parseInteger(row.price, 0, VANITY_MAX_PRICE_SC)
    if (price === null) errors.price = validation.price
    if (price !== null && price > 0) priced += 1

    if (
      Object.keys(errors).length > 0 ||
      minLen === null ||
      price === null ||
      patterns.length === 0
    ) {
      hasError = true
      return
    }
    tiers.push({ code, name, patterns, min_len: minLen, price_sc: price })
  })

  if (hasError) return { payload: null, errors: { rows: rowErrors } }
  if (form.enabled && priced === 0) {
    return { payload: null, errors: { general: validation.needsPricedTier, rows: rowErrors } }
  }
  return { payload: { enabled: form.enabled, tiers }, errors: { rows: rowErrors } }
}

export const adminVanityConfigQuery = () =>
  queryOptions({
    queryKey: [...GROWTH_QUERY_PREFIX, 'admin', 'vanity-config'],
    queryFn: async (): Promise<VanityConfigPayload> => {
      const raw = record(await api.get('/growth/vanity-config'))
      return {
        enabled: raw.enabled === true,
        tiers: Array.isArray(raw.tiers)
          ? raw.tiers.map((tier) => {
              const row = record(tier)
              return {
                code: String(row.code ?? ''),
                name: String(row.name ?? ''),
                patterns: Array.isArray(row.patterns) ? row.patterns.map(String) : [],
                min_len: Number(row.min_len ?? 0),
                price_sc: Number(row.price_sc ?? 0),
              }
            })
          : [],
      }
    },
    staleTime: 10_000,
  })

export async function saveAdminVanityConfig(
  payload: VanityConfigPayload,
): Promise<VanityConfigPayload> {
  const raw = record(await api.put('/growth/vanity-config', payload))
  return {
    enabled: raw.enabled === true,
    tiers: Array.isArray(raw.tiers)
      ? raw.tiers.map((tier) => {
          const row = record(tier)
          return {
            code: String(row.code ?? ''),
            name: String(row.name ?? ''),
            patterns: Array.isArray(row.patterns) ? row.patterns.map(String) : [],
            min_len: Number(row.min_len ?? 0),
            price_sc: Number(row.price_sc ?? 0),
          }
        })
      : [],
  }
}
