import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 旧冲正与反结账 已迁移到 `/console/ops/tools/reversal`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/admin/tools')({
  component: legacyRedirectComponent('/console/ops/tools/reversal'),
})
