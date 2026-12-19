/**
 * IP 直连的类型与状态展示映射。买家页与运营页共用，文案统一取自 copy.ts。
 */

import { copy } from '@/copy'
import type { TagTone } from '@/ui'

import type { DirectIPKind, DirectIPStatus } from './types'

const shared = copy.pages.directIpCommon

export function directIPKindLabel(kind: DirectIPKind): string {
  return shared.kinds[kind] ?? kind
}

export interface DirectIPStatusMeta {
  label: string
  tone: TagTone
}

export function directIPStatusMeta(status: DirectIPStatus): DirectIPStatusMeta {
  const label = shared.statuses[status] ?? status
  switch (status) {
    case 'pending':
      return { label, tone: 'warning' }
    case 'approved':
      return { label, tone: 'success' }
    case 'rejected':
      return { label, tone: 'danger' }
    case 'cancelled':
    default:
      return { label, tone: 'neutral' }
  }
}
