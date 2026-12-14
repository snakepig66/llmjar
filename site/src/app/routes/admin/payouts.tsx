import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 旧提现审批 已迁移到 `/console/ops/review/payouts`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/admin/payouts')({
  component: legacyRedirectComponent('/console/ops/review/payouts'),
})
