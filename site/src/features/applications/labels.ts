/**
 * 申请类型、状态与目标的展示映射。买家页与运营页共用，文案取自 copy.ts。
 */

import { copy } from '@/copy'
import type { TagTone } from '@/ui'

import type { ApplicationStatus, ApplicationType } from './types'

const shared = copy.pages.applicationCommon

export function applicationTypeLabel(type: ApplicationType): string {
  return shared.types[type] ?? type
}

export interface ApplicationStatusMeta {
  label: string
  tone: TagTone
}

export function applicationStatusMeta(status: ApplicationStatus): ApplicationStatusMeta {
  const label = shared.statuses[status] ?? status
  switch (status) {
    case 'pending':
      return { label, tone: 'warning' }
    case 'approved':
      return { label, tone: 'success' }
    case 'rejected':
    default:
      return { label, tone: 'danger' }
  }
}

/** 认证/解封以 listing 为目标；新模型申请以模型名称为目标。 */
export function applicationTargetLabel(application: {
  type: ApplicationType
  listing_id: number
  model: string
}): string {
  if (application.type === 'new_model') {
    return application.model.trim() || shared.targetEmpty
  }
  if (application.listing_id > 0) return shared.targetListing(application.listing_id)
  return application.model.trim() || shared.targetEmpty
}
