/**
 * 申请中心领域的共享类型与边界常量。
 *
 * 字段与 model/application.go、controller/application.go 一一对应：时间戳为
 * Unix 秒整数；model 在后端会 trim 并转小写后存储/去重，message 仅 trim。
 * 用户视图不含 user_id 与 reviewed_by；管理列表额外带 user_id、username 与
 * reviewed_by。
 */

export const APPLICATION_TYPES = ['certification', 'new_model', 'unban'] as const

export type ApplicationType = (typeof APPLICATION_TYPES)[number]

export const APPLICATION_STATUSES = ['pending', 'approved', 'rejected'] as const

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number]

export type ApplicationTypeFilter = ApplicationType | 'all'

export type ApplicationStatusFilter = ApplicationStatus | 'all'

export const APPLICATION_PAGE_SIZE = 10

/** model.ApplicationMaxMessageRunes：申请说明 trim 后 1..1000 个字符。 */
export const APPLICATION_MAX_MESSAGE_RUNES = 1000
/** model.ApplicationMaxModelRunes：新模型名称 trim 后 1..100 个字符。 */
export const APPLICATION_MAX_MODEL_RUNES = 100
/** model.ApplicationMaxReviewNoteRunes：审核备注／拒绝原因 ≤500 个字符。 */
export const APPLICATION_MAX_REVIEW_NOTE_RUNES = 500

/** 用户视图的申请记录（不含 user_id 与 reviewed_by）。 */
export interface Application {
  id: number
  type: ApplicationType
  listing_id: number
  model: string
  message: string
  status: ApplicationStatus
  review_note: string
  reviewed_at: number
  created_at: number
  updated_at: number
}

/** 管理列表的申请记录：额外带申请人 user_id、username 与审核人 reviewed_by。 */
export interface AdminApplication extends Application {
  user_id: number
  username: string
  reviewed_by: number
}

/** 分页信封 { page, page_size, total, items }。 */
export interface ApplicationPage<T> {
  page: number
  page_size: number
  total: number
  items: T[]
}
