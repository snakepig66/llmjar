/**
 * IP 直连领域的共享类型与边界常量。
 *
 * 字段与 model/direct_ip.go 一一对应：地址与节点名在入库前由后端规范化
 * （IPv4 点分十进制、IPv6 压缩形式、域名小写），金额是整数分（int64），
 * 时间戳是 Unix 秒。前端只用 bigint 保存分值，展示时复用 lib/money。
 */

export const DIRECT_IP_KINDS = ['ipv4', 'ipv6', 'domain'] as const

export type DirectIPKind = (typeof DIRECT_IP_KINDS)[number]

export const DIRECT_IP_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const

export type DirectIPStatus = (typeof DIRECT_IP_STATUSES)[number]

/** model.DirectIPConfig：节点选项为空数组时表示不限节点。 */
export interface DirectIPConfig {
  enabled: boolean
  min_topup_cents: bigint
  node_options: string[]
}

/** model.DirectIPApplication。 */
export interface DirectIPApplication {
  id: number
  user_id: number
  kind: DirectIPKind
  address: string
  node: string
  note: string
  status: DirectIPStatus
  reject_reason: string
  reviewed_by: number
  reviewed_at: number
  created_at: number
  updated_at: number
}

/** model.DirectIPApplicationAdminView：运营列表额外带申请人用户名。 */
export interface DirectIPAdminApplication extends DirectIPApplication {
  username: string
}

/** GET /api/user/direct-ip 的响应。 */
export interface DirectIPStatusOverview {
  config: DirectIPConfig
  eligible: boolean
  cumulative_topup_cents: bigint
  pending: DirectIPApplication | null
  approved: DirectIPApplication | null
}

/** 分页信封 { page, page_size, total, items }。 */
export interface DirectIPPage<T> {
  page: number
  page_size: number
  total: number
  items: T[]
}

export const DIRECT_IP_PAGE_SIZE = 10

export const DIRECT_IP_MAX_ADDRESS_RUNES = 255
export const DIRECT_IP_MAX_NODE_RUNES = 50
export const DIRECT_IP_MAX_NOTE_RUNES = 500
export const DIRECT_IP_MAX_NODE_OPTIONS = 100

/** model.DirectIPMinTopUpCentsMax：门槛上限 1,000,000,000,000 分。 */
export const DIRECT_IP_MIN_TOPUP_CENTS_MAX = 1_000_000_000_000n
