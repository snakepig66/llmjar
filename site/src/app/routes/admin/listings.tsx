import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 旧挂单审核 已迁移到 `/console/ops/review`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/admin/listings')({
  component: legacyRedirectComponent('/console/ops/review'),
})
