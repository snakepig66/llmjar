/**
 * IP 直连申请的前端校验。
 *
 * 规则逐条对齐 model/direct_ip.go：
 *  - kind 只能是 ipv4 / ipv6 / domain；
 *  - 地址绝不 trim，包含空白即无效；IPv4 为点分十进制（拒绝前导零、端口、
 *    CIDR、IPv4 映射地址），IPv6 拒绝 IPv4 映射/区域标识/CIDR/方括号，域名按
 *    小写 ASCII 标签校验（至少两级、末级含字母），拒绝 URL/端口/路径/空白；
 *  - node 为空表示未指定；非空时须为 1..50 个可打印字符，且 node_options
 *    非空时必须是其中一项；note trim 后最多 500 个字符。
 * 后端仍是最终权威，这里提前给出与后端一致的错误，避免无效请求。
 */

import { copy } from '@/copy'

import {
  DIRECT_IP_KINDS,
  DIRECT_IP_MAX_ADDRESS_RUNES,
  DIRECT_IP_MAX_NODE_RUNES,
  DIRECT_IP_MAX_NOTE_RUNES,
  type DirectIPKind,
} from './types'

const validation = copy.pages.consoleDirectIp.validation

/** 与后端 utf8.RuneCountInString 一致，按 Unicode 码点计数（emoji 算 1 个）。 */
export function runeLength(value: string): number {
  return Array.from(value).length
}

/** 与后端一致：拒绝 C0 控制字符与 DEL（0x7f）。 */
export function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * IPv4：严格点分十进制，每段 0..255，不允许前导零、空白、端口、路径或冒号。
 * 与 Go net.ParseIP（现代版本拒绝前导零）和 model 的额外冒号限制一致。
 */
export function isValidIPv4(raw: string): boolean {
  if (raw === '' || /\s/.test(raw) || raw.includes(':')) return false
  return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(
    raw,
  )
}

/**
 * IPv6：仅十六进制分组与单次 `::` 压缩；拒绝 IPv4 内嵌/映射形式、区域标识、
 * CIDR、方括号、端口和空白。分组数规则与 Go net.ParseIP 一致。
 */
export function isValidIPv6(raw: string): boolean {
  if (raw === '' || /[\s%\/[\]]/.test(raw)) return false
  if (raw.includes('.')) return false
  if (!raw.includes(':')) return false

  const halves = raw.split('::')
  if (halves.length > 2) return false

  const groupsOf = (half: string, allowEmpty: boolean): string[] | null => {
    if (half === '') return allowEmpty ? [] : null
    const groups = half.split(':')
    if (groups.some((group) => !/^[0-9a-fA-F]{1,4}$/.test(group))) return null
    return groups
  }

  const left = groupsOf(halves[0] ?? '', halves.length === 2)
  if (!left) return false
  if (halves.length === 1) return left.length === 8
  const right = groupsOf(halves[1] ?? '', true)
  if (!right) return false
  return left.length + right.length <= 7
}

/**
 * 域名：与 model.isValidDirectIPDomain 一致。先转小写（后端如此），再要求
 * 长度 4..253、至少两级标签、每级 1..63 个 [a-z0-9-] 且首尾不为连字符，
 * 末级至少 2 个字符且含字母。空白、URL、端口、路径、下划线、非 ASCII 均失败。
 */
export function isValidDomain(raw: string): boolean {
  const domain = raw.toLowerCase()
  if (domain.length < 4 || domain.length > 253) return false
  const labels = domain.split('.')
  if (labels.length < 2) return false
  for (let index = 0; index < labels.length; index += 1) {
    const label = labels[index] ?? ''
    if (label.length === 0 || label.length > 63) return false
    if (label.startsWith('-') || label.endsWith('-')) return false
    if (!/^[a-z0-9-]+$/.test(label)) return false
    if (index === labels.length - 1) {
      if (label.length < 2) return false
      if (!/[a-z]/.test(label)) return false
    }
  }
  return true
}

function addressError(kind: DirectIPKind, raw: string): string | null {
  if (raw.trim() === '') return validation.addressRequired
  if (runeLength(raw) > DIRECT_IP_MAX_ADDRESS_RUNES) return validation.addressTooLong
  if (kind === 'ipv4') return isValidIPv4(raw) ? null : validation.ipv4Invalid
  if (kind === 'ipv6') return isValidIPv6(raw) ? null : validation.ipv6Invalid
  return isValidDomain(raw) ? null : validation.domainInvalid
}

export interface DirectIPApplicationFormState {
  kind: DirectIPKind
  address: string
  node: string
  note: string
}

export type DirectIPApplicationField = keyof DirectIPApplicationFormState

export type DirectIPApplicationFieldErrors = Partial<
  Record<DirectIPApplicationField, string>
>

export interface DirectIPApplicationPayload {
  kind: DirectIPKind
  address: string
  node: string
  note: string
}

export interface DirectIPApplicationValidation {
  payload: DirectIPApplicationPayload | null
  errors: DirectIPApplicationFieldErrors
}

export function validateDirectIPApplicationForm(
  form: DirectIPApplicationFormState,
  nodeOptions: readonly string[],
): DirectIPApplicationValidation {
  const errors: DirectIPApplicationFieldErrors = {}

  const kind = form.kind
  const kindValid = DIRECT_IP_KINDS.includes(kind)
  if (!kindValid) {
    errors.kind = validation.kindInvalid
  }

  const addressProblem = kindValid ? addressError(kind, form.address) : null
  if (addressProblem) errors.address = addressProblem

  const node = form.node.trim()
  if (node !== '') {
    if (runeLength(node) > DIRECT_IP_MAX_NODE_RUNES || hasControlChars(node)) {
      errors.node = validation.nodeTooLong
    } else if (nodeOptions.length > 0 && !nodeOptions.includes(node)) {
      errors.node = validation.nodeNotOption
    }
  }

  const note = form.note.trim()
  if (runeLength(note) > DIRECT_IP_MAX_NOTE_RUNES) {
    errors.note = validation.noteTooLong
  }

  if (Object.keys(errors).length > 0) {
    return { payload: null, errors }
  }

  return {
    payload: {
      kind,
      // 地址保持原样：后端不接受任何空白，也不会替调用方 trim。
      address: form.address,
      node,
      note,
    },
    errors: {},
  }
}
