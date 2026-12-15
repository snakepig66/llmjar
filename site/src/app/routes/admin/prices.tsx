import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 旧价目表 已迁移到 `/console/ops/pricing`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/admin/prices')({
  component: legacyRedirectComponent('/console/ops/pricing'),
})
