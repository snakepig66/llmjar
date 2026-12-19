/**
 * 发票领域的共享类型与边界常量。
 *
 * 字段与 model/invoice.go、controller/invoice.go 一一对应：金额一律为整数分
 * （int64，JSON 里可能是 number 或字符串），时间戳为 Unix 秒。前端在表单与
 * 校验中使用 bigint 保存分值，展示统一走 formatCents（基于 lib/money）。
 * 申请记录里的 kind_name/tax_rate_bps 是创建时的快照，不会随后续配置变化。
 */

export const INVOICE_STATUSES = ['pending', 'issued', 'rejected', 'cancelled'] as const

export type InvoiceStatus = (typeof INVOICE_STATUSES)[number]

export const INVOICE_PAGE_SIZE = 10

/** model.InvoiceMinAmountCentsMax：最低开票金额上限 1,000,000,000,000 分。 */
export const INVOICE_MIN_AMOUNT_CENTS_MAX = 1_000_000_000_000n
/** model.InvoiceMaxKinds：最多 20 个发票类型。 */
export const INVOICE_MAX_KINDS = 20
/** model.InvoiceMaxKindCodeRunes：编码 1..32 位 [a-z0-9_-]。 */
export const INVOICE_MAX_KIND_CODE_RUNES = 32
/** model.InvoiceMaxKindNameRunes：名称 1..50 个字符。 */
export const INVOICE_MAX_KIND_NAME_RUNES = 50
/** model.InvoiceMaxTaxRateBps：税率 0..5000 基点（0..50%）。 */
export const INVOICE_MAX_TAX_RATE_BPS = 5000
/** model.InvoiceMaxTitleRunes / TaxNo / Email / Note / InvoiceNo / RejectReason。 */
export const INVOICE_MAX_TITLE_RUNES = 100
export const INVOICE_MAX_TAX_NO_RUNES = 100
export const INVOICE_MAX_EMAIL_RUNES = 255
export const INVOICE_MAX_NOTE_RUNES = 500
export const INVOICE_MAX_INVOICE_NO_RUNES = 100
export const INVOICE_MAX_REJECT_REASON_RUNES = 500

/** JSON number 可精确表示的最大整数分；超过它无法安全地用 Number 提交。 */
export const INVOICE_MAX_AMOUNT_CENTS = BigInt(Number.MAX_SAFE_INTEGER)

/** model.InvoiceKindConfig。 */
export interface InvoiceKindConfig {
  code: string
  name: string
  tax_rate_bps: number
}

/** model.InvoiceConfig：enabled 时 kinds 仍可为空，此时申请会报类型不可用。 */
export interface InvoiceConfig {
  enabled: boolean
  min_amount_cents: bigint
  email_required: boolean
  kinds: InvoiceKindConfig[]
}

/** model.InvoiceRequest。 */
export interface InvoiceRequest {
  id: number
  user_id: number
  kind: string
  kind_name: string
  tax_rate_bps: number
  amount_cents: bigint
  tax_cents: bigint
  face_amount_cents: bigint
  title: string
  tax_no: string
  email: string
  note: string
  status: InvoiceStatus
  invoice_no: string
  reject_reason: string
  reviewed_by: number
  reviewed_at: number
  created_at: number
  updated_at: number
}

/** model.InvoiceRequestAdminView：运营列表额外带申请人用户名。 */
export interface InvoiceAdminRequest extends InvoiceRequest {
  username: string
}

/** GET /api/user/invoices 的响应（controller.invoiceUserSummary）。 */
export interface InvoiceSummary {
  config: InvoiceConfig
  total_topup_cents: bigint
  used_cents: bigint
  available_cents: bigint
}

/** 分页信封 { page, page_size, total, items }。 */
export interface InvoicePage<T> {
  page: number
  page_size: number
  total: number
  items: T[]
}
