/**
 * 发票申请、开具与拒绝的前端校验。
 *
 * 规则对齐 model/invoice.go 与 controller/invoice.go：
 *  - 申请金额为正整数分，不低于配置最低金额且不超过当前可开票额度；
 *  - title trim 后 1..100 个字符；tax_no ≤100；note ≤500；
 *  - email 可选或按 email_required 必填；规则同后端 normalizeInvoiceEmail：
 *    最多 255 字符、不含空白/控制字符、单个 @、本地部分 1..64 且不以点开头/
 *    结尾、不含连续点、域名复用 IP 直连的域名规则（后端同样复用
 *    isValidDirectIPDomain）；
 *  - 开票发票号 trim 后 1..100；管理员备注与拒绝原因 ≤500。
 *
 * 后端仍是最终权威，这里提前给出与后端一致的错误，避免无效请求。
 */

import { copy } from '@/copy'
import { isValidDomain, runeLength } from '@/features/direct-ip/validation'

import { formatCents, yuanToCents } from './money'
import {
  INVOICE_MAX_AMOUNT_CENTS,
  INVOICE_MAX_EMAIL_RUNES,
  INVOICE_MAX_INVOICE_NO_RUNES,
  INVOICE_MAX_NOTE_RUNES,
  INVOICE_MAX_REJECT_REASON_RUNES,
  INVOICE_MAX_TAX_NO_RUNES,
  INVOICE_MAX_TITLE_RUNES,
  type InvoiceConfig,
  type InvoiceSummary,
} from './types'

const validation = copy.pages.consoleInvoices.validation
const issueDialog = copy.pages.adminInvoices.review.issueDialog
const rejectDialog = copy.pages.adminInvoices.review.rejectDialog

export interface InvoiceRequestFormState {
  kind: string
  amountYuan: string
  title: string
  taxNo: string
  email: string
  note: string
}

export type InvoiceRequestField = keyof InvoiceRequestFormState

export type InvoiceRequestFieldErrors = Partial<Record<InvoiceRequestField, string>>

export interface InvoiceRequestPayload {
  kind: string
  amount_cents: number
  title: string
  tax_no: string
  email: string
  note: string
}

export interface InvoiceRequestValidation {
  payload: InvoiceRequestPayload | null
  errors: InvoiceRequestFieldErrors
}

/** 与后端 normalizeInvoiceEmail 一致：空串也返回 false（必填由调用方判断）。 */
export function isValidInvoiceEmail(raw: string): boolean {
  const email = raw.trim()
  if (email === '') return false
  if (runeLength(email) > INVOICE_MAX_EMAIL_RUNES) return false
  for (const char of email) {
    const code = char.codePointAt(0) ?? 0
    // 后端拒绝 r <= 0x20（含空格）与 DEL；其他空白字符不受此条限制。
    if (code <= 0x20 || code === 0x7f) return false
  }
  const at = email.indexOf('@')
  if (at <= 0 || email.indexOf('@', at + 1) !== -1) return false
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (runeLength(local) > 64) return false
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  return isValidDomain(domain.toLowerCase())
}

export function validateInvoiceRequestForm(
  form: InvoiceRequestFormState,
  config: InvoiceConfig,
  availableCents: bigint,
): InvoiceRequestValidation {
  const errors: InvoiceRequestFieldErrors = {}

  const kind = config.kinds.find((item) => item.code === form.kind) ?? config.kinds[0]
  if (config.kinds.length === 0 || !kind) {
    errors.kind = validation.kindUnavailable
  }

  const cents = yuanToCents(form.amountYuan)
  if (cents === null) {
    errors.amountYuan = validation.amountFormat
  } else if (cents <= 0n) {
    errors.amountYuan = validation.amountPositive
  } else if (cents > INVOICE_MAX_AMOUNT_CENTS) {
    errors.amountYuan = validation.amountTooLarge
  } else if (cents < config.min_amount_cents) {
    errors.amountYuan = validation.amountBelowMin(formatCents(config.min_amount_cents))
  } else if (cents > availableCents) {
    errors.amountYuan = validation.amountExceedsAvailable(formatCents(availableCents))
  }

  const title = form.title.trim()
  if (title === '') {
    errors.title = validation.titleRequired
  } else if (runeLength(title) > INVOICE_MAX_TITLE_RUNES) {
    errors.title = validation.titleTooLong
  }

  const taxNo = form.taxNo.trim()
  if (runeLength(taxNo) > INVOICE_MAX_TAX_NO_RUNES) {
    errors.taxNo = validation.taxNoTooLong
  }

  const email = form.email.trim()
  if (runeLength(email) > INVOICE_MAX_EMAIL_RUNES) {
    errors.email = validation.emailTooLong
  } else if (email !== '' && !isValidInvoiceEmail(email)) {
    errors.email = validation.emailInvalid
  } else if (config.email_required && email === '') {
    errors.email = validation.emailRequired
  }

  const note = form.note.trim()
  if (runeLength(note) > INVOICE_MAX_NOTE_RUNES) {
    errors.note = validation.noteTooLong
  }

  if (Object.keys(errors).length > 0 || !kind || cents === null) {
    return { payload: null, errors }
  }

  return {
    payload: {
      kind: kind.code,
      amount_cents: Number(cents),
      title,
      tax_no: taxNo,
      email,
      note,
    },
    errors: {},
  }
}

export interface InvoiceIssuePayload {
  invoice_no: string
  note: string
}

export interface InvoiceIssueValidation {
  payload: InvoiceIssuePayload | null
  errors: { invoiceNo?: string; note?: string }
}

export function validateInvoiceIssueForm(
  invoiceNoRaw: string,
  noteRaw: string,
): InvoiceIssueValidation {
  const errors: { invoiceNo?: string; note?: string } = {}
  const invoiceNo = invoiceNoRaw.trim()
  if (invoiceNo === '') {
    errors.invoiceNo = issueDialog.invoiceNoRequired
  } else if (runeLength(invoiceNo) > INVOICE_MAX_INVOICE_NO_RUNES) {
    errors.invoiceNo = issueDialog.invoiceNoTooLong
  }
  const note = noteRaw.trim()
  if (runeLength(note) > INVOICE_MAX_NOTE_RUNES) {
    errors.note = issueDialog.noteTooLong
  }
  if (Object.keys(errors).length > 0) {
    return { payload: null, errors }
  }
  return { payload: { invoice_no: invoiceNo, note }, errors: {} }
}

export interface InvoiceRejectValidation {
  payload: { note: string } | null
  error: string | null
}

export function validateInvoiceRejectForm(noteRaw: string): InvoiceRejectValidation {
  const note = noteRaw.trim()
  if (runeLength(note) > INVOICE_MAX_REJECT_REASON_RUNES) {
    return { payload: null, error: rejectDialog.noteTooLong }
  }
  return { payload: { note }, error: null }
}

export type InvoiceApplyBlock = 'disabled' | 'noKinds' | 'noQuota' | 'belowMin'

/**
 * 判断当前用户能否提交新的开票申请，并返回阻断原因。
 * 与后端口径一致：功能开启、至少配置一个类型、可开票额度为正且达到最低金额。
 */
export function invoiceApplyBlock(summary: InvoiceSummary): InvoiceApplyBlock | null {
  if (!summary.config.enabled) return 'disabled'
  if (summary.config.kinds.length === 0) return 'noKinds'
  if (summary.available_cents <= 0n) return 'noQuota'
  if (summary.available_cents < summary.config.min_amount_cents) return 'belowMin'
  return null
}
