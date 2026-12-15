import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 旧按次计价 已迁移到 `/console/ops/pricing/per-call`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/admin/per-call-prices')({
  component: legacyRedirectComponent('/console/ops/pricing/per-call'),
})
