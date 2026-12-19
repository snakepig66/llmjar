import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import { auditActionLabel } from '../audit-labels'

const page = copy.pages.adminAudit
const CJK = /[\u4e00-\u9fff]/

// 后端已落盘的运营动作标识（controller/channel_review.go、invoice.go、
// direct_ip.go、ad_slots.go、waf.go）；新增动作时同步补充中文映射与此列表。
const NEW_OPERATION_ACTIONS = [
  'channel_review.remove_sc',
  'invoice.request',
  'invoice.cancel',
  'invoice.issue',
  'invoice.reject',
  'direct_ip.request',
  'direct_ip.cancel',
  'direct_ip.approve',
  'direct_ip.reject',
  'ad_order.approve',
  'ad_order.reject',
  'application.approve',
  'application.reject',
  'waf.ban',
  'waf.unban',
] as const

describe('auditActionLabel', () => {
  it('maps every new operation action to a Chinese label', () => {
    for (const action of NEW_OPERATION_ACTIONS) {
      const label = auditActionLabel(action)
      expect(label, action).not.toBe(action)
      expect(label, action).toMatch(CJK)
    }
  })

  it('keeps unknown actions as raw identifiers and maps generic to the generic label', () => {
    expect(auditActionLabel('redemption.create')).toBe('redemption.create')
    expect(auditActionLabel('custom.unknown')).toBe('custom.unknown')
    expect(auditActionLabel('generic')).toBe(page.genericAction)
    expect(auditActionLabel('')).toBe('')
  })
})
