/**
 * 成长值领域共享类型与边界常量。
 *
 * 字段与 model/growth.go、controller/growth.go 一一对应：level / min_growth /
 * growth 均为整数；时间戳为 Unix 秒整数；充值金额为整数分（money_cents）。
 * 成长值口径：每笔 status=success 的充值每满 ¥1 计 1 成长值，单笔不足 ¥1
 * 计 0（该笔仍会出现在成长记录中）。
 */

export const GROWTH_MAX_TIERS = 20
export const GROWTH_MIN_LEVEL = 1
export const GROWTH_MAX_LEVEL = 99
export const GROWTH_MAX_MIN_GROWTH = 1_000_000_000_000
export const GROWTH_MAX_NAME_RUNES = 50
export const GROWTH_MAX_BENEFITS_RUNES = 500
export const GROWTH_HISTORY_PAGE_SIZE = 10
export const GROWTH_MAX_ADJUSTMENT = 1_000_000_000_000
export const GROWTH_MAX_ADJUST_REASON_RUNES = 500
export const GROWTH_ADJUSTMENT_PAGE_SIZE = 10
export const GROWTH_MAX_MEDALS = 50
export const GROWTH_MAX_MEDAL_CODE_RUNES = 32
export const GROWTH_MAX_MEDAL_NAME_RUNES = 50
export const GROWTH_MAX_MEDAL_DESC_RUNES = 200
export const GROWTH_MAX_MEDAL_ICON_RUNES = 16
export const GROWTH_MAX_MEDAL_SORT = 10000
/** 窗口时长上限（一周 168 小时），与 model.FreeWindowMaxHours 一致。 */
export const GROWTH_MAX_FREE_WINDOW_HOURS = 168
/** 免费模型清单条数上限，与 model.FreeWindowMaxModels 一致。 */
export const GROWTH_MAX_FREE_WINDOW_MODELS = 100

export interface GrowthTier {
  level: number
  name: string
  min_growth: number
  benefits: string
}

export interface GrowthProgress {
  /** 当前档内的成长值（tier 为 null 时即总成长值）。 */
  current: number
  /** 当前档到下一档所需的成长值跨度（无下一档时为 0）。 */
  span: number
  /** 距离下一档还差多少成长值（无下一档时为 0）。 */
  remaining: number
  /** 与 remaining 同值；两个字段都由后端返回。 */
  to_next: number
  /** 0..100 的整数，向下取整；已达最高档为 100，无等级时为 0。 */
  percent: number
}

export interface GrowthMedal {
  code: string
  name: string
  description: string
  icon: string
  min_growth: number
  sort: number
  earned: boolean
  /** 由 SC 商店购买获得（不随成长值回落变灰）。 */
  purchased: boolean
}

export interface GrowthStatus {
  growth: number
  tier: GrowthTier | null
  next_tier: GrowthTier | null
  progress: GrowthProgress
  medals: GrowthMedal[]
  earned_medals: number
}

/** 运营端勋章配置行（含 enabled，用户端视图只给已启用的）。 */
export interface GrowthMedalConfig {
  code: string
  name: string
  description: string
  icon: string
  min_growth: number
  sort: number
  enabled: boolean
}

/** PUT /api/growth/medals 的请求体。 */
export interface GrowthMedalsPayload {
  medals: GrowthMedalConfig[]
}

export interface GrowthHistoryItem {
  id: number
  trade_no: string
  money_cents: bigint
  growth: number
  created_at: number
}

/** 分页信封 { page, page_size, total, items }。 */
export interface GrowthHistoryPage {
  page: number
  page_size: number
  total: number
  items: GrowthHistoryItem[]
}

/** PUT /api/growth/tiers 的请求体。 */
export interface GrowthTiersPayload {
  tiers: GrowthTier[]
}

/** 运营对单个用户成长值的手工调整记录（用户只读自己的一份）。 */
export interface GrowthAdjustmentItem {
  id: number
  /** 带符号：正数为增加、负数为扣减。 */
  delta: number
  reason: string
  created_at: number
}

/** 调整记录分页信封。 */
export interface GrowthAdjustmentPage {
  page: number
  page_size: number
  total: number
  items: GrowthAdjustmentItem[]
}

/** POST /api/growth/adjust 的请求体。 */
export interface GrowthAdjustmentPayload {
  user_id: number
  delta: number
  reason: string
}

/** POST /api/growth/adjust 的返回：调整后的成长值总量。 */
export interface GrowthAdjustmentResult {
  user_id: number
  growth: number
  delta: number
  ref: string
}

/**
 * 每周免费模型窗口的配置（GET/PUT /api/growth/free-window）。
 *
 * 窗口是时间区间而不是小时额度：开启后连续 `hours` 小时内，`models` 里的模型
 * 不扣额度，到期自动结束；每周（北京时间 ISO 周）只能开启一次，不累计、不结转。
 */
export interface FreeWindowConfig {
  enabled: boolean
  hours: number
  min_tier_level: number
  models: string[]
  /** 续期单价（SC/小时）；0 表示不开放续期。 */
  renew_price_sc_per_hour: number
  /** 单次续期可购买的最长小时数。 */
  renew_max_hours: number
}

/** 用户端的窗口状态（GET/POST /api/user/free-window[/start]）。 */
export interface FreeWindowState extends FreeWindowConfig {
  /** 当前成长等级是否达到 min_tier_level。 */
  eligible: boolean
  /** 当前时刻窗口是否仍在进行中。 */
  active: boolean
  /** 本周是否还能开启（功能已开放、等级达标、本周尚未开启）。 */
  can_start: boolean
  /** 已开启窗口所属的 ISO 周，例如 2026-W52；未开启时是当前周。 */
  week_key: string
  /** 窗口开始时间（Unix 秒）；未开启时为 0。 */
  starts_at: number
  /** 窗口结束时间（Unix 秒）；未开启时为 0。 */
  expires_at: number
  /** 窗口剩余秒数；未开启或已结束时为 0。 */
  remaining_seconds: number
  /** 续期单价（SC/小时）；0 表示运营未开放续期。 */
  /** 当前是否可以续期（窗口进行中、已定价且未到一周上限）。 */
  can_renew: boolean
}
