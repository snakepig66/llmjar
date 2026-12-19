/**
 * 审计日志的中文展示标签与语义色，页面列表与详情抽屉共用。
 * 后端返回的类别、角色、结果与失败原因都是语言无关标识；未知值保留原样
 * （失败原因未知时显示代码，便于排查），不把英文固定文案直接当标签展示。
 */

import { copy } from '@/copy'

import { auditCategoryKey, auditRoleKey } from './audit-api'

const page = copy.pages.adminAudit

export type AuditTagTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger'

export function auditCategoryLabel(category: string): string {
  return page.categories[auditCategoryKey(category)]
}

export function auditCategoryTone(category: string): AuditTagTone {
  switch (auditCategoryKey(category)) {
    case 'login':
      return 'brand'
    case 'security':
      return 'warning'
    case 'access_token':
      return 'success'
    default:
      return 'neutral'
  }
}

export function auditRoleLabel(role: number): string {
  return page.roles[auditRoleKey(role)]
}

export function auditAuthMethodLabel(method: string): string {
  if (method === 'session') return page.authMethods.session
  if (method === 'access_token') return page.authMethods.access_token
  return method || page.drawer.none
}

export function auditResultLabel(success: boolean): string {
  return success ? page.result.success : page.result.failed
}

/**
 * 动作中文标签：只映射已登记的新增运营动作，未知动作保留后端原始标识，
 * 便于排查；`generic` 走通用文案。
 */
export function auditActionLabel(action: string): string {
  if (action === 'generic') return page.genericAction
  const labels = page.actions as Record<string, string>
  return labels[action] ?? action
}

export function auditFailureReasonLabel(reason: string): string {
  if (!reason) return ''
  const labels = page.failureReasons as Record<string, string>
  return labels[reason] ?? reason
}
