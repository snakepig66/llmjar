/**
 * 运营后台 · 发票 API、配置表单模型与校验。
 *
 * 后端契约（controller/invoice.go、router/api-router.go，整组 RootAuth + /api/admin 前缀）：
 *  - GET  /api/admin/invoices/config
 *         -> { enabled, min_amount_cents, email_required, kinds:[{code,name,tax_rate_bps}] }
 *  - PUT  /api/admin/invoices/config
 *         { enabled, min_amount_cents, email_required, kinds } -> 归一化后的配置
 *  - GET  /api/admin/invoices/requests?status=&page=&page_size=
 *         -> PageInfo<申请 + username>
 *  - POST /api/admin/invoices/requests/:id/issue { invoice_no, note? }
 *  - POST /api/admin/invoices/requests/:id/reject { note? }
 *
 * 配置里的最低金额以“元”编辑、提交为整数分；税率以百分比（最多两位小数）
 * 编辑、提交为基点（600 = 6%）。换算全程用 bigint / 整数，不经过浮点。
 * 类型校验对齐 model.ValidateInvoiceConfig：编码 1..32 位 [a-z0-9_-] 且唯一、
 * 名称 1..50 个字符、税率 0..5000 基点、最多 20 个类型。
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import { runeLength } from '@/features/direct-ip/validation'
import {
  INVOICE_QUERY_PREFIX,
  normalizeInvoiceConfig,
  normalizeInvoiceRequest,
} from '@/features/invoices/api'
import {
  bpsToPercentInput,
  centsToYuanInput,
  percentToBps,
  yuanToCents,
} from '@/features/invoices/money'
import {
  INVOICE_MAX_KINDS,
  INVOICE_MAX_KIND_CODE_RUNES,
  INVOICE_MAX_KIND_NAME_RUNES,
  INVOICE_MAX_TAX_RATE_BPS,
  INVOICE_MIN_AMOUNT_CENTS_MAX,
  INVOICE_PAGE_SIZE,
  type InvoiceAdminRequest,
  type InvoiceConfig,
  type InvoiceKindConfig,
  type InvoicePage,
  type InvoiceStatus,
} from '@/features/invoices/types'

export const ADMIN_INVOICE_PAGE_SIZE = INVOICE_PAGE_SIZE

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

export function normalizeAdminInvoiceRequest(raw: unknown): InvoiceAdminRequest {
  const username = record(raw).username
  return {
    ...normalizeInvoiceRequest(raw),
    username: typeof username === 'string' ? username : '',
  }
}

function normalizeAdminPage(
  raw: unknown,
  page: number,
  pageSize: number,
): InvoicePage<InvoiceAdminRequest> {
  const row = record(raw)
  const items = Array.isArray(row.items)
    ? row.items.map(normalizeAdminInvoiceRequest)
    : []
  return {
    page: typeof row.page === 'number' ? row.page : page,
    page_size: typeof row.page_size === 'number' ? row.page_size : pageSize,
    total: typeof row.total === 'number' ? row.total : items.length,
    items,
  }
}

export const adminInvoiceConfigQuery = () =>
  queryOptions({
    queryKey: [...INVOICE_QUERY_PREFIX, 'admin', 'config'],
    queryFn: async (): Promise<InvoiceConfig> =>
      normalizeInvoiceConfig(await api.get('/admin/invoices/config')),
    staleTime: 10_000,
  })

export const adminInvoiceRequestsQuery = (
  status: InvoiceStatus | 'all',
  page = 1,
  pageSize: number = ADMIN_INVOICE_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...INVOICE_QUERY_PREFIX, 'admin', 'requests', status, page, pageSize],
    queryFn: async (): Promise<InvoicePage<InvoiceAdminRequest>> => {
      const data = await api.get('/admin/invoices/requests', {
        query: {
          status: status === 'all' ? undefined : status,
          page,
          page_size: pageSize,
        },
      })
      return normalizeAdminPage(data, page, pageSize)
    },
    staleTime: 10_000,
  })

export interface AdminInvoiceConfigPayload {
  enabled: boolean
  min_amount_cents: number
  email_required: boolean
  kinds: InvoiceKindConfig[]
}

export async function saveAdminInvoiceConfig(
  input: AdminInvoiceConfigPayload,
): Promise<InvoiceConfig> {
  return normalizeInvoiceConfig(await api.put('/admin/invoices/config', input))
}

export interface AdminInvoiceIssueInput {
  invoice_no: string
  note: string
}

export async function issueAdminInvoiceRequest(
  id: number,
  input: AdminInvoiceIssueInput,
): Promise<InvoiceAdminRequest> {
  return normalizeAdminInvoiceRequest(
    await api.post(
      `/admin/invoices/requests/${encodeURIComponent(String(id))}/issue`,
      input,
    ),
  )
}

export async function rejectAdminInvoiceRequest(
  id: number,
  note: string,
): Promise<InvoiceAdminRequest> {
  return normalizeAdminInvoiceRequest(
    await api.post(
      `/admin/invoices/requests/${encodeURIComponent(String(id))}/reject`,
      { note },
    ),
  )
}

export interface InvoiceKindFormRow {
  code: string
  name: string
  taxRatePercent: string
}

export interface InvoiceConfigFormState {
  enabled: boolean
  minAmount: string
  emailRequired: boolean
  kinds: InvoiceKindFormRow[]
}

export interface InvoiceKindRowErrors {
  code?: string
  name?: string
  taxRate?: string
}

export type InvoiceConfigFieldErrors = {
  minAmount?: string
  kinds?: Array<InvoiceKindRowErrors | undefined>
  kindsGeneral?: string
}

export interface InvoiceConfigValidation {
  payload: AdminInvoiceConfigPayload | null
  errors: InvoiceConfigFieldErrors
}

export function invoiceConfigFormFromConfig(config: InvoiceConfig): InvoiceConfigFormState {
  return {
    enabled: config.enabled,
    minAmount: centsToYuanInput(config.min_amount_cents),
    emailRequired: config.email_required,
    kinds: config.kinds.map((kind) => ({
      code: kind.code,
      name: kind.name,
      taxRatePercent: bpsToPercentInput(kind.tax_rate_bps),
    })),
  }
}

/** 只用于判断服务端配置是否变化；任一字段变化都重置表单基线。 */
export function invoiceConfigSignature(config: InvoiceConfig): string {
  const kinds = config.kinds
    .map((kind) => `${kind.code}\t${kind.name}\t${kind.tax_rate_bps}`)
    .join('\n')
  return `${config.enabled}|${config.min_amount_cents}|${config.email_required}|${kinds}`
}

/** 与 model.isValidInvoiceKindCode 一致：1..32 位小写字母、数字、_ 或 -。 */
function isValidInvoiceKindCode(code: string): boolean {
  if (code.length < 1 || code.length > INVOICE_MAX_KIND_CODE_RUNES) return false
  return /^[a-z0-9_-]+$/.test(code)
}

export function validateInvoiceConfigForm(
  form: InvoiceConfigFormState,
): InvoiceConfigValidation {
  const validation = copy.pages.adminInvoices.config.validation
  const errors: InvoiceConfigFieldErrors = {}

  const cents = yuanToCents(form.minAmount)
  if (cents === null) errors.minAmount = validation.minFormat
  else if (cents < 0n) errors.minAmount = validation.minNegative
  else if (cents > INVOICE_MIN_AMOUNT_CENTS_MAX) errors.minAmount = validation.minTooHigh

  const rowErrors: Array<InvoiceKindRowErrors | undefined> = []
  const kinds: InvoiceKindConfig[] = []
  const seenCodes = new Set<string>()
  let hasRowErrors = false
  form.kinds.forEach((row, index) => {
    const position = index + 1
    const rowError: InvoiceKindRowErrors = {}
    const code = row.code.trim()
    if (code === '') {
      rowError.code = validation.codeRequired(position)
    } else if (!isValidInvoiceKindCode(code)) {
      rowError.code = validation.codeInvalid(position)
    } else if (seenCodes.has(code)) {
      rowError.code = validation.codeDuplicate(position, code)
    } else {
      seenCodes.add(code)
    }

    const name = row.name.trim()
    if (name === '') {
      rowError.name = validation.nameRequired(position)
    } else if (runeLength(name) > INVOICE_MAX_KIND_NAME_RUNES) {
      rowError.name = validation.nameTooLong(position)
    }

    const bps = percentToBps(row.taxRatePercent)
    if (bps === null) {
      rowError.taxRate = validation.taxRateFormat(position)
    } else if (bps > INVOICE_MAX_TAX_RATE_BPS) {
      rowError.taxRate = validation.taxRateRange(position)
    }

    if (Object.keys(rowError).length > 0) {
      hasRowErrors = true
      rowErrors[index] = rowError
      return
    }
    kinds.push({ code, name, tax_rate_bps: bps ?? 0 })
  })

  if (form.kinds.length > INVOICE_MAX_KINDS) {
    errors.kindsGeneral = validation.tooManyKinds
  }
  if (hasRowErrors) errors.kinds = rowErrors

  if (Object.keys(errors).length > 0 || hasRowErrors || cents === null) {
    return { payload: null, errors }
  }

  return {
    payload: {
      enabled: form.enabled,
      min_amount_cents: Number(cents),
      email_required: form.emailRequired,
      kinds,
    },
    errors: {},
  }
}
