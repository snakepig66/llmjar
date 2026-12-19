/**
 * 运营后台 · IP 直连 API、配置表单模型与审批校验。
 *
 * 后端契约（controller/direct_ip.go、router/api-router.go，整组 RootAuth + /api/admin 前缀）：
 *  - GET  /api/admin/direct-ip/config
 *         -> { enabled, min_topup_cents, node_options }
 *  - PUT  /api/admin/direct-ip/config
 *         { enabled, min_topup_cents, node_options } -> 归一化后的配置
 *  - GET  /api/admin/direct-ip/applications?status=&page=&page_size=
 *         -> PageInfo<申请 + username>
 *  - POST /api/admin/direct-ip/applications/:id/approve { node? }
 *  - POST /api/admin/direct-ip/applications/:id/reject { note? }
 *
 * 配置里的门槛以“元”编辑、提交为整数分（BigInt 精确换算，不经过浮点）；
 * node_options 以每行一个节点名编辑，保存时 trim、去重，空行忽略。审批节点
 * 为空表示保留申请节点；非空时必须为当前节点选项之一（node_options 为空时
 * 任意 1..50 可打印字符节点名均可）。
 */

import { queryOptions } from '@tanstack/react-query'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import {
  normalizeDirectIPApplication,
  normalizeDirectIPConfig,
} from '@/features/direct-ip/api'
import { centsToYuanInput, yuanToCents } from '@/features/direct-ip/money'
import {
  DIRECT_IP_MAX_NODE_OPTIONS,
  DIRECT_IP_MAX_NODE_RUNES,
  DIRECT_IP_MAX_NOTE_RUNES,
  DIRECT_IP_MIN_TOPUP_CENTS_MAX,
  DIRECT_IP_PAGE_SIZE,
  type DirectIPApplication,
  type DirectIPAdminApplication,
  type DirectIPConfig,
  type DirectIPPage,
  type DirectIPStatus,
} from '@/features/direct-ip/types'
import { hasControlChars, runeLength } from '@/features/direct-ip/validation'

export const ADMIN_DIRECT_IP_QUERY_PREFIX = ['direct-ip', 'admin'] as const
export const ADMIN_DIRECT_IP_PAGE_SIZE = DIRECT_IP_PAGE_SIZE

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

export function normalizeAdminDirectIPApplication(raw: unknown): DirectIPAdminApplication {
  const username = record(raw).username
  return {
    ...normalizeDirectIPApplication(raw),
    username: typeof username === 'string' ? username : '',
  }
}

function normalizeAdminPage(
  raw: unknown,
  page: number,
  pageSize: number,
): DirectIPPage<DirectIPAdminApplication> {
  const row = record(raw)
  const items = Array.isArray(row.items)
    ? row.items.map(normalizeAdminDirectIPApplication)
    : []
  return {
    page: typeof row.page === 'number' ? row.page : page,
    page_size: typeof row.page_size === 'number' ? row.page_size : pageSize,
    total: typeof row.total === 'number' ? row.total : items.length,
    items,
  }
}

export const adminDirectIPConfigQuery = () =>
  queryOptions({
    queryKey: [...ADMIN_DIRECT_IP_QUERY_PREFIX, 'config'],
    queryFn: async (): Promise<DirectIPConfig> =>
      normalizeDirectIPConfig(await api.get('/admin/direct-ip/config')),
    staleTime: 10_000,
  })

export const adminDirectIPApplicationsQuery = (
  status: DirectIPStatus | 'all',
  page = 1,
  pageSize: number = ADMIN_DIRECT_IP_PAGE_SIZE,
) =>
  queryOptions({
    queryKey: [...ADMIN_DIRECT_IP_QUERY_PREFIX, 'applications', status, page, pageSize],
    queryFn: async (): Promise<DirectIPPage<DirectIPAdminApplication>> => {
      const data = await api.get('/admin/direct-ip/applications', {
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

export interface AdminDirectIPConfigPayload {
  enabled: boolean
  min_topup_cents: number
  node_options: string[]
}

export async function saveAdminDirectIPConfig(
  input: AdminDirectIPConfigPayload,
): Promise<DirectIPConfig> {
  return normalizeDirectIPConfig(await api.put('/admin/direct-ip/config', input))
}

export async function approveAdminDirectIPApplication(
  id: number,
  node: string,
): Promise<DirectIPApplication> {
  return normalizeDirectIPApplication(
    await api.post(
      `/admin/direct-ip/applications/${encodeURIComponent(String(id))}/approve`,
      { node },
    ),
  )
}

export async function rejectAdminDirectIPApplication(
  id: number,
  note: string,
): Promise<DirectIPApplication> {
  return normalizeDirectIPApplication(
    await api.post(
      `/admin/direct-ip/applications/${encodeURIComponent(String(id))}/reject`,
      { note },
    ),
  )
}

export interface DirectIPConfigFormState {
  enabled: boolean
  minTopUp: string
  nodeOptions: string
}

export type DirectIPConfigFieldErrors = Partial<Record<'minTopUp' | 'nodeOptions', string>>

export interface DirectIPConfigValidation {
  payload: AdminDirectIPConfigPayload | null
  errors: DirectIPConfigFieldErrors
}

export function directIPConfigFormFromConfig(config: DirectIPConfig): DirectIPConfigFormState {
  return {
    enabled: config.enabled,
    minTopUp: centsToYuanInput(config.min_topup_cents),
    nodeOptions: config.node_options.join('\n'),
  }
}

/** 只用于判断服务端配置是否变化；任一字段变化都重置表单基线。 */
export function directIPConfigSignature(config: DirectIPConfig): string {
  return `${config.enabled}|${config.min_topup_cents}|${config.node_options.join('\u0000')}`
}

export interface ParsedNodeOptions {
  nodes: string[]
  /** 第一处非法节点的 1-based 行号；全部合法为 null。 */
  invalidLine: number | null
}

/** 把 textarea 文本解析为去重后的节点列表；空行忽略，首尾空白去除。 */
export function parseDirectIPNodeOptions(raw: string): ParsedNodeOptions {
  const nodes: string[] = []
  const seen = new Set<string>()
  let invalidLine: number | null = null
  const lines = raw.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const node = (lines[index] ?? '').trim()
    if (node === '') continue
    if (runeLength(node) > DIRECT_IP_MAX_NODE_RUNES || hasControlChars(node)) {
      if (invalidLine === null) invalidLine = index + 1
      continue
    }
    if (seen.has(node)) continue
    seen.add(node)
    nodes.push(node)
  }
  return { nodes, invalidLine }
}

/** 表单校验并生成 PUT payload；规则与 model.ValidateDirectIPConfig 一一对应。 */
export function validateDirectIPConfigForm(
  form: DirectIPConfigFormState,
): DirectIPConfigValidation {
  const validation = copy.pages.adminDirectIp.config.validation
  const errors: DirectIPConfigFieldErrors = {}

  const cents = yuanToCents(form.minTopUp)
  if (cents === null) errors.minTopUp = validation.minFormat
  else if (cents < 0n) errors.minTopUp = validation.minNegative
  else if (cents > DIRECT_IP_MIN_TOPUP_CENTS_MAX) errors.minTopUp = validation.minTooHigh

  const parsed = parseDirectIPNodeOptions(form.nodeOptions)
  if (parsed.invalidLine !== null) {
    errors.nodeOptions = validation.nodeInvalid(parsed.invalidLine)
  } else if (parsed.nodes.length > DIRECT_IP_MAX_NODE_OPTIONS) {
    errors.nodeOptions = validation.tooManyNodes
  }

  if (Object.keys(errors).length > 0 || cents === null) {
    return { payload: null, errors }
  }

  return {
    payload: {
      enabled: form.enabled,
      min_topup_cents: Number(cents),
      node_options: parsed.nodes,
    },
    errors: {},
  }
}

export interface DirectIPApprovalNodeResult {
  /** 传给 approve 接口的 node：空串表示保留申请节点。 */
  node: string
  error: string | null
}

/**
 * 校验审批时的节点覆盖。空覆盖保留申请节点；若当前 node_options 非空且
 * 保留的申请节点已不在选项内，提前报错（后端会以同样原因 400）。
 */
export function validateDirectIPApprovalNode(
  overrideRaw: string,
  requestedNode: string,
  nodeOptions: readonly string[],
): DirectIPApprovalNodeResult {
  const dialog = copy.pages.adminDirectIp.review.approveDialog
  const override = overrideRaw.trim()
  if (override !== '') {
    if (runeLength(override) > DIRECT_IP_MAX_NODE_RUNES || hasControlChars(override)) {
      return { node: '', error: dialog.nodeInvalid }
    }
    if (nodeOptions.length > 0 && !nodeOptions.includes(override)) {
      return { node: '', error: dialog.nodeNotOption }
    }
    return { node: override, error: null }
  }
  if (requestedNode === '') return { node: '', error: null }
  if (nodeOptions.length > 0 && !nodeOptions.includes(requestedNode)) {
    return { node: '', error: dialog.keepNodeInvalid(requestedNode) }
  }
  return { node: '', error: null }
}

/** 拒绝原因 trim 后最多 500 个字符；返回错误文案，合法返回 null。 */
export function validateDirectIPRejectReason(raw: string): string | null {
  const note = raw.trim()
  if (runeLength(note) > DIRECT_IP_MAX_NOTE_RUNES) {
    return copy.pages.adminDirectIp.review.rejectDialog.noteTooLong
  }
  return null
}
