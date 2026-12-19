/**
 * 发票状态展示映射。买家页与运营页共用，文案取自 copy.ts。
 */

import { copy } from '@/copy'
import type { TagTone } from '@/ui'

import type { InvoiceStatus } from './types'

const shared = copy.pages.invoiceCommon

export interface InvoiceStatusMeta {
  label: string
  tone: TagTone
}

export function invoiceStatusMeta(status: InvoiceStatus): InvoiceStatusMeta {
  const label = shared.statuses[status] ?? status
  switch (status) {
    case 'pending':
      return { label, tone: 'warning' }
    case 'issued':
      return { label, tone: 'success' }
    case 'rejected':
      return { label, tone: 'danger' }
    case 'cancelled':
    default:
      return { label, tone: 'neutral' }
  }
}
