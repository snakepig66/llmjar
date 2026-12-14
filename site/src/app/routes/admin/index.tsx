import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 旧运营首页 已迁移到 `/console/ops/pricing`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/admin/')({
  component: legacyRedirectComponent('/console/ops/pricing'),
})
